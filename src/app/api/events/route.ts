import { isSessionActive, requireAdmin } from "@/lib/auth";
import { subscribeEvents } from "@/db/pubsub";
import { handleApiError, isValidUuid } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  let sessionId: string;
  const view = new URL(request.url).searchParams.get("view");
  try {
    ({ sessionId } = await requireAdmin());
  } catch (err) {
    return handleApiError(err);
  }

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

      send("connected", { ok: true, ts: Date.now() });

      const unsub = subscribeEvents("new_email", (payload) => {
        try {
          const parsed = JSON.parse(payload);
          send("new_email", {
            accountId: parsed.accountId,
            emailId: parsed.emailId,
            receivedAt: parsed.receivedAt,
          });
        } catch {
          // ignore
        }
      });

      const removed = subscribeEvents("flags_changed", (payload) => {
        // The originating view already applies the change to its list and reader.
        if (view && isValidUuid(view)) {
          try {
            if (JSON.parse(payload).view === view) return;
          } catch {
            /* Refresh when a notification was malformed. */
          }
        }
        send("revalidate", {});
      });
      let stopped = false;
      function finish() {
        if (stopped) return;
        cleanup();
        try {
          controller.close();
        } catch {
          /* already disconnected */
        }
      }
      async function checkSession() {
        try {
          if (!(await isSessionActive(sessionId)) && !stopped) {
            send("session_ended", {});
            finish();
          }
        } catch {
          // A failed check lets EventSource reconnect through requireAdmin.
          finish();
        }
      }
      const revoked = subscribeEvents("session_changed", () => void checkSession());
      let ticks = 0;
      const heartbeat = setInterval(() => {
        if (++ticks % 3 === 0) void checkSession();
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, 25_000);

      cleanup = () => {
        stopped = true;
        clearInterval(heartbeat);
        unsub();
        removed();
        revoked();
        request.signal.removeEventListener("abort", finish);
      };

      if (request.signal.aborted) finish();
      else request.signal.addEventListener("abort", finish, { once: true });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
