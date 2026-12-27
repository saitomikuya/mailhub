import { EventEmitter } from "node:events";
import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import { subscribeEvents, closePubSub } from "@/db/pubsub";

const sockets = vi.hoisted(
  () => [] as (EventEmitter & { queries: string[]; outstanding: number; max: number })[],
);
vi.mock("@/db", () => ({ getDatabaseUrl: () => "fixture" }));
vi.mock("pg", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    Client: class extends EventEmitter {
      queries: string[] = [];
      outstanding = 0;
      max = 0;
      constructor() {
        super();
        sockets.push(this);
      }
      async connect() {}
      async query(q: string) {
        this.max = Math.max(++this.outstanding, this.max);
        this.queries.push(q);
        await Promise.resolve();
        this.outstanding--;
      }
      async end() {}
    },
  };
});
beforeEach(() => {
  sockets.length = 0;
  vi.useFakeTimers();
});
afterEach(async () => {
  await closePubSub();
  vi.useRealTimers();
});
describe("shared PostgreSQL notifications", () => {
  it("serializes LISTEN and reuses the listener across tab changes", async () => {
    const received = vi.fn();
    const unsub = subscribeEvents("new_email", received);
    const unsubFlags = subscribeEvents("flags_changed", vi.fn());
    await vi.advanceTimersByTimeAsync(1);
    const socket = sockets[0];
    expect(socket.max).toBe(1);
    expect(new Set(socket.queries).size).toEqual(5);
    socket.emit("notification", { channel: "new_email", payload: "one" });
    unsub();
    unsubFlags();
    socket.emit("notification", { channel: "new_email", payload: "ignored" });
    const next = subscribeEvents("new_email", received);
    socket.emit("notification", { channel: "new_email", payload: "two" });
    next();
    expect(sockets.length).toBe(1);
    expect(socket.queries.length).toBe(5);
    expect(received.mock.calls).toEqual([["one"], ["two"]]);
  });
  it("reconnects once and ignores late errors from the old connection", async () => {
    const signal = vi.fn();
    subscribeEvents("flags_changed", signal);
    await vi.advanceTimersByTimeAsync(1);
    const old = sockets[0];
    old.emit("error", new Error("disconnected"));
    old.emit("end");
    await vi.advanceTimersByTimeAsync(3100);
    expect(sockets.length).toBe(2);
    expect(signal).toHaveBeenCalledWith('{"reconnected":true}');
    old.emit("end");
    await vi.advanceTimersByTimeAsync(3200);
    expect(sockets.length).toBe(2);
    sockets[1].emit("notification", { channel: "flags_changed", payload: "next" });
    expect(signal).toHaveBeenLastCalledWith("next");
  });
  it("cancels a pending reconnect on worker shutdown", async () => {
    subscribeEvents("new_email", vi.fn());
    await vi.advanceTimersByTimeAsync(1);
    sockets[0].emit("end");
    await closePubSub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets.length).toBe(1);
  });
});
