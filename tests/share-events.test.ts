import { describe, expect, it, vi } from "vitest";
import { setImmediate as tick } from "node:timers/promises";
import type { PubSubChannel } from "@/db/pubsub";
import type { ShareRule } from "@/db/schema";
import { sha256Hex } from "@/lib/crypto";
import { ShareEvents } from "@/lib/share-events";

function fixture(
  load: (r: ShareRule) => Promise<Set<string> | null> = async () => new Set(["one", "two"]),
) {
  const callbacks = new Map<string, (s: string) => void>();
  const listen = vi.fn((channel: PubSubChannel, cb: (s: string) => void) => {
    callbacks.set(channel, cb);
    return () => {
      callbacks.delete(channel);
    };
  });
  const fetch = vi.fn(load);
  const events = new ShareEvents(fetch, listen);
  const add = (id: string, addr?: string, overrides: Partial<ShareRule> = {}) => {
    const target = { message: vi.fn(), invalidate: vi.fn() };
    const off = events.subscribe(
      {
        id,
        token: "test-" + id,
        accountIds: ["box"],
        updatedAt: new Date(1000),
        whitelistConfig: addr ? { recipientScope: "envelope", recipientEmails: [addr] } : {},
        ...overrides,
      } as ShareRule,
      target,
    );
    return { ...target, off };
  };
  const send = (channel: string, payload: object) =>
    callbacks.get(channel)?.(JSON.stringify(payload));
  const mail = (id: string, addr?: string) =>
    send("new_email", {
      emailId: id,
      accountId: "box",
      delivery: addr ? sha256Hex(addr) : undefined,
    });
  return { cacheSize: () => callbacks.size, add, send, mail, listen, fetch };
}

describe("public event delivery", () => {
  it("parses once, separates addresses and bounds each batch by visibility", async () => {
    const { add, listen, fetch, mail, cacheSize } = fixture();
    const same = Array.from({ length: 20 }, () => add("target", " Inbox@Example.invalid "));
    const other = add("other", "other@example.invalid");
    const otherBox = add("otherbox", "inbox@example.invalid", { accountIds: ["different"] });
    const single = add("only", "inbox@example.invalid", { sourceEmailId: "different" });
    for (const id of ["one", "one", "hidden", "two"]) mail(id, "inbox@example.invalid");
    await tick();
    expect(listen).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenCalledTimes(1);
    for (const s of same)
      expect(s.message.mock.calls.map((c) => c[0].emailId)).toEqual(["one", "two"]);
    for (const s of [other, otherBox, single]) expect(s.message).not.toHaveBeenCalled();
    for (const s of [other, otherBox, single, ...same]) {
      s.off();
      s.off();
    }
    expect(cacheSize()).toBe(0);
  });
  it("keeps legacy header rules and coarse removals, but filters known envelope deletions", async () => {
    const { add, send, mail, fetch } = fixture();
    const a = add("a", "a@example.invalid"),
      b = add("b", "b@example.invalid"),
      c = add("all"),
      d = add("disabled", undefined, { accountIds: ["different"] });
    const notify = (deliveries?: string[]) =>
      send("flags_changed", { accountIds: ["box"], removed: true, deliveries });
    notify([sha256Hex("a@example.invalid")]);
    expect(a.invalidate).toHaveBeenCalledTimes(1);
    expect(c.invalidate).toHaveBeenCalledTimes(1);
    expect(b.invalidate).not.toHaveBeenCalled();
    notify();
    notify(["malformed"]);
    notify([]);
    expect(b.invalidate).toHaveBeenCalledTimes(3);
    expect(d.invalidate).not.toHaveBeenCalled();
    mail("one");
    await tick();
    await tick();
    expect(fetch).toHaveBeenCalledTimes(3);
    send("flags_changed", { reconnected: true });
    expect(d.invalidate).toHaveBeenCalledWith("revalidate");
  });
  it("invalidates pending checks immediately if the rule changes or mail disappears", async () => {
    const done = Promise.withResolvers<Set<string>>();
    const { add, send, mail } = fixture(() => done.promise);
    const a = add("a");
    const b = add("b");
    const c = add("c");
    mail("one");
    await tick();
    send("rule_changed", { id: "a" });
    expect(a.invalidate).toHaveBeenCalledWith("rule_changed");
    c.off();
    send("flags_changed", { removed: true, accountIds: ["box"] });
    done.resolve(new Set(["one"]));
    await tick();
    await tick();
    expect(b.invalidate).toHaveBeenCalledWith("revalidate");
    for (const s of [a, b, c]) expect(s.message).not.toHaveBeenCalled();
  });
  it("allows at most two queries, keeps versions apart and processes subsequent arrivals", async () => {
    let running = 0,
      peak = 0;
    const pause = Promise.withResolvers<void>();
    const { add, mail, fetch } = fixture(async (rule) => {
      peak = Math.max(peak, ++running);
      await pause.promise;
      running--;
      return rule.updatedAt.valueOf() === 1000 ? null : new Set(["one", "two"]);
    });
    const old = add("a");
    const others = Array.from({ length: 8 }, (_, i) =>
      add(i ? "n" + i : "a", undefined, { updatedAt: new Date(2000) }),
    );
    mail("one");
    await tick();
    mail("two");
    expect(fetch).toHaveBeenCalledTimes(2);
    pause.resolve();
    for (let i = 0; i < 12; i++) await tick();
    expect(peak).toBe(2);
    expect(old.message).not.toHaveBeenCalled();
    expect(old.invalidate).toHaveBeenCalledWith("rule_changed");
    for (const s of others)
      expect(s.message.mock.calls.map((c) => c[0].emailId)).toEqual(["one", "two"]);
  });
  it("does not deliver any result when verification fails or the last listener exits", async () => {
    const { add, mail, fetch } = fixture(async () => {
      throw new Error("offline");
    });
    const a = add("a"),
      b = add("b");
    mail("one");
    a.off();
    await tick();
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(b.message).not.toHaveBeenCalled();
    b.off();
    mail("two");
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
