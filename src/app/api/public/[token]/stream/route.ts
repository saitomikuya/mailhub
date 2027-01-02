import { subscribeEvents, type NewEmailEvent } from "@/db/pubsub";
import { getClientIp, handleApiError, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { accessDeadline, findActiveRule } from "@/lib/share-access";
import { sha256Hex } from "@/lib/crypto";
import type { ShareRule } from "@/db/schema";
import { verifyPublicEmailAccess } from "@/lib/public-share";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// Share only in-flight event matching. Each subscriber is independently
// authorised and the cached promise dies as soon as the query finishes.
const matching = new Map<string, Promise<boolean>>();
function matchesEvent(rule: ShareRule, emailId: string) {
  const key = [rule.id, rule.updatedAt.valueOf(), emailId].join("/");
  const active = matching.get(key);
  if (active) return active;
  const pending = findActiveRule(rule.token)
    .then(
      async (current) =>
        !!current &&
        current.id === rule.id &&
        current.updatedAt.valueOf() === rule.updatedAt.valueOf() &&
        Boolean(await verifyPublicEmailAccess(current, emailId)),
    )
    .finally(() => matching.delete(key));
  matching.set(key, pending);
  return pending;
}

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

  const rule = await findActiveRule(token).catch(handleApiError);
  if (rule instanceof Response) return rule;
  if (!rule) {
    return new Response("Not found", {
      status: 404,
      headers: PUBLIC_NOINDEX_HEADERS,
    });
  }

  const deadline = await accessDeadline(rule).catch(handleApiError);
  if (deadline instanceof Response) return deadline;
  const deliveries =
    rule.whitelistConfig.recipientScope === "envelope"
      ? new Set(rule.whitelistConfig.recipientEmails?.map((a) => sha256Hex(a.toLowerCase().trim())))
      : null;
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

      send("connected", {
        ok: true,
        version: rule.updatedAt,
        serverTime: Date.now(),
        deadline: Number.isFinite(deadline) ? deadline : null,
      });

      const unsub = subscribeEvents("new_email", (payload) => {
        void (async () => {
          try {
            const evt = JSON.parse(payload) as NewEmailEvent;
            if (
              !targetAccounts.has(evt.accountId) ||
              (rule.sourceEmailId && rule.sourceEmailId !== evt.emailId)
            )
              return;
            if (deliveries && evt.delivery && !deliveries.has(evt.delivery)) return;
            if (
              Date.now() >= deadline ||
              !(await matchesEvent(rule, evt.emailId)) ||
              Date.now() >= deadline
            )
              return;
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
          if (
            evt.reconnected ||
            (evt.removed && evt.accountIds.some((id) => targetAccounts.has(id)))
          )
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

      let expiry: ReturnType<typeof setTimeout> | undefined;
      const expire = () => {
        if (!Number.isFinite(deadline)) return;
        if (Date.now() < deadline) {
          expiry = setTimeout(expire, Math.max(1, Math.min(2000000000, deadline - Date.now())));
          return;
        }
        send("rule_changed", {});
        cleanup();
        try {
          controller.close();
        } catch {
          /* closed */
        }
      };
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, 25000);

      cleanup = () => {
        clearInterval(heartbeat);
        clearTimeout(expiry);
        unsub();
        changed();
        removed();
      };
      expire();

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
