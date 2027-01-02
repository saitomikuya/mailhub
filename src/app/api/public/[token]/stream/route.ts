import { ShareEvents } from "@/lib/share-events";
import { getClientIp, handleApiError, PUBLIC_NOINDEX_HEADERS } from "@/lib/http";
import { accessDeadline, findActiveRule } from "@/lib/share-access";
import { visiblePublicIds } from "@/lib/public-share";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// Routing is only an optimisation. Verify the persisted rule and the
// visible window before publishing any message identifier.
const shares = new ShareEvents(async (rule) => {
  const active = await findActiveRule(rule.token);
  if (!active || active.id !== rule.id || active.updatedAt.valueOf() !== rule.updatedAt.valueOf())
    return null;
  return visiblePublicIds(active);
});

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

      const close = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // Already disconnected.
        }
      };
      const unsubscribe = shares.subscribe(rule, {
        message(evt) {
          if (Date.now() < deadline)
            send("new_email", { emailId: evt.emailId, receivedAt: evt.receivedAt });
        },
        invalidate(reason) {
          send(reason, {});
          if (reason === "rule_changed") close();
        },
      });

      let expiry: ReturnType<typeof setTimeout> | undefined;
      const expire = () => {
        if (!Number.isFinite(deadline)) return;
        if (Date.now() < deadline) {
          expiry = setTimeout(expire, Math.max(1, Math.min(2000000000, deadline - Date.now())));
          return;
        }
        send("rule_changed", {});
        close();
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
        unsubscribe();
        request.signal.removeEventListener("abort", close);
      };
      if (request.signal.aborted) close();
      else {
        request.signal.addEventListener("abort", close, { once: true });
        expire();
      }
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
