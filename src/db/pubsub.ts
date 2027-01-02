import { Client } from "pg";
import { getDatabaseUrl, getPool } from "./index";

const channels = [
  "new_email",
  "sync_request",
  "rule_changed",
  "flags_changed",
  "session_changed",
] as const;
export type PubSubChannel = (typeof channels)[number];

export interface NewEmailEvent {
  emailId: string;
  accountId: string;
  receivedAt: string;
  delivery?: string;
}

export interface SyncRequestEvent {
  accountId: string;
  force?: boolean;
}

export async function publishEvent<T extends object>(
  channel: PubSubChannel,
  payload: T,
): Promise<void> {
  try {
    const pool = getPool();
    const text = JSON.stringify(payload);
    await pool.query("SELECT pg_notify($1, $2)", [channel, text]);
  } catch (err) {
    console.error(`[pubsub] failed to publish on ${channel}:`, err);
  }
}

type Handler = (payload: string) => void;

class ListenerHub {
  private client: Client | null = null;
  private connectedBefore = false;
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private handlers = new Map<PubSubChannel, Set<Handler>>();

  subscribe(channel: PubSubChannel, handler: Handler): () => void {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
    }
    set.add(handler);
    if (!this.client && !this.reconnectTimer) void this.connect();

    return () => {
      const current = this.handlers.get(channel);
      if (!current) return;
      current.delete(handler);
    };
  }

  private async connect(): Promise<void> {
    if (this.client || this.closed) return;
    const client = new Client({
      connectionString: getDatabaseUrl(),
      connectionTimeoutMillis: 10000,
      keepAlive: true,
    });
    this.client = client;
    const reconnect = () => {
      // A late error/end from the previous socket must not close its replacement.
      if (this.client !== client) return;
      this.client = null;
      void client.end().catch(() => undefined);
      if (this.closed || this.reconnectTimer) return;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        void this.connect();
      }, 3000);
      this.reconnectTimer.unref?.();
    };
    client.on("notification", (msg) => {
      if (this.client !== client) return;
      for (const fn of this.handlers.get(msg.channel as PubSubChannel) ?? []) {
        try {
          fn(msg.payload ?? "{}");
        } catch (err) {
          console.error("[pubsub] handler error", err);
        }
      }
    });
    client.on("error", reconnect);
    client.on("end", reconnect);
    try {
      await client.connect();
      // Subscribe once per connection, in sequence. Toggling browser tabs or
      // opening many streams must not enqueue concurrent queries on one client.
      for (const channel of channels) {
        if (this.client !== client) return;
        await client.query(`LISTEN "${channel}"`);
      }
      if (this.connectedBefore) {
        // Notifications during a database outage are transient. Ask clients
        // to re-read their current view on the next successful connection.
        for (const fn of this.handlers.get("flags_changed") ?? []) fn('{"reconnected":true}');
      }
      this.connectedBefore = true;
    } catch (err) {
      if (this.closed) return;
      console.error("[pubsub] connection failed", err instanceof Error ? err.name : "error");
      reconnect();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.client) {
      const client = this.client;
      this.client = null;
      await client.end().catch(() => undefined);
    }
  }
}

const globalHub = globalThis as unknown as { __mailhubListenerHub?: ListenerHub };

function getHub(): ListenerHub {
  if (!globalHub.__mailhubListenerHub) {
    globalHub.__mailhubListenerHub = new ListenerHub();
  }
  return globalHub.__mailhubListenerHub;
}

export function subscribeEvents(channel: PubSubChannel, handler: Handler): () => void {
  return getHub().subscribe(channel, handler);
}

export async function closePubSub(): Promise<void> {
  if (globalHub.__mailhubListenerHub) {
    await globalHub.__mailhubListenerHub.close();
    globalHub.__mailhubListenerHub = undefined;
  }
}
