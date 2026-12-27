import { subscribeEvents, type NewEmailEvent } from "@/db/pubsub";
import { getClientIp, handleApiError, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { getActiveRuleByToken, verifyPublicEmailAccess } from "@/lib/public-share";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const ip = getClientIp(request);
  const rl = checkRateLimit(`pub:stream:${token}:${ip}`, 20, 60_000);
  if (!rl.allowed) {
    return new Response("Too many connections", {
      status: 429,
      headers: PUBLIC_NOINDEX_HEADERS,
    });
  }

  const rule = await getActiveRuleByToken(token).catch(handleApiError);
  if (rule instanceof Response) return rule;
  if (!rule) {
    return new Response("Not found", {
      status: 404,
      headers: PUBLIC_NOINDEX_HEADERS,
    });
  }

  const targetAccounts = new Set(rule.accountIds);
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // stream already closed
        }
      };

      send("connected", { ok: true });

      const unsub = subscribeEvents("new_email", (payload) => {
        void (async () => {
          try {
            const evt = JSON.parse(payload) as NewEmailEvent;
            if (
              !targetAccounts.has(evt.accountId) ||
              (rule.sourceEmailId && rule.sourceEmailId !== evt.emailId)
            )
              return;
            const currentRule = await getActiveRuleByToken(token);
            if (!currentRule) return;
            const allowed = await verifyPublicEmailAccess(currentRule, evt.emailId);
            if (!allowed) return;
            send("new_email", { emailId: evt.emailId, receivedAt: evt.receivedAt });
          } catch {
            // ignore
          }
        })();
      });

      const removed = subscribeEvents("flags_changed", (payload) => {
        try {
          const evt = JSON.parse(payload) as {
            accountIds: string[];
            removed: boolean;
            reconnected?: boolean;
          };
          if (evt.reconnected || (evt.removed && evt.accountIds.some((id) => targetAccounts.has(id))))
            send("revalidate", {});
        } catch {
          /* Ignore invalid notifications. */
        }
      });
      const changed = subscribeEvents("rule_changed", (payload) => {
        try {
          if (JSON.parse(payload).id === rule.id) {
            send("rule_changed", {});
            cleanup();
            controller.close();
          }
        } catch {
          /* Client disconnected. */
        }
      });

      const heartbeat = setInterval(() => {
        if (rule.expiresAt && rule.expiresAt.valueOf() <= Date.now()) {
          send("rule_changed", {});
          cleanup();
          try {
            controller.close();
          } catch {
            /* already closed */
          }
          return;
        }
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, 25_000);

      cleanup = () => {
        clearInterval(heartbeat);
        unsub();
        changed();
        removed();
      };

      request.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      ...PUBLIC_NOINDEX_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
