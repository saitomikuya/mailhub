import type { ShareRule } from "@/db/schema";
import { subscribeEvents, type NewEmailEvent } from "@/db/pubsub";
import { sha256Hex } from "./crypto";

type Listener = {
  message: (event: NewEmailEvent) => void;
  invalidate: (event: "rule_changed" | "revalidate") => void;
};
type Audience = {
  rule: ShareRule;
  accounts: Set<string>;
  deliveries: Set<string> | null;
  listeners: Set<Listener>;
  pending: Map<string, NewEmailEvent>;
  revision: number;
  busy: boolean;
};
type Index = Map<string, Set<Audience>>;

function index(map: Index, key: string, group: Audience, add: boolean) {
  let set = map.get(key);
  if (add) {
    if (!set) map.set(key, (set = new Set()));
    set.add(group);
  } else {
    set?.delete(group);
    if (!set?.size) map.delete(key);
  }
}

// One notification parser per Web process. Index account and address separately
// so a rule with many of each uses O(accounts + addresses) entries.
export class ShareEvents {
  private rules: Index = new Map();
  private accounts: Index = new Map();
  private unscoped: Index = new Map();
  private deliveries: Index = new Map();
  private pending = new Set<Audience>();
  private subscriptions: (() => void)[] = [];
  private running = 0;
  private scheduled = false;
  constructor(
    private visibleIds: (rule: ShareRule) => Promise<Set<string> | null>,
    private listen = subscribeEvents,
  ) {}

  subscribe(rule: ShareRule, listener: Listener) {
    const current = [...(this.rules.get(rule.id) ?? [])].find(
      (group) =>
        group.rule.updatedAt.valueOf() === rule.updatedAt.valueOf() &&
        group.rule.token === rule.token,
    );
    const wl = rule.whitelistConfig;
    const group: Audience = current ?? {
      rule,
      accounts: new Set(rule.accountIds),
      deliveries:
        wl.recipientScope === "envelope"
          ? new Set((wl.recipientEmails ?? []).map((a) => sha256Hex(a.trim().toLowerCase())))
          : null,
      listeners: new Set(),
      pending: new Map(),
      busy: false,
      revision: 0,
    };
    if (!current) this.indexGroup(group, true);
    group.listeners.add(listener);
    if (!this.subscriptions.length)
      this.subscriptions = [
        this.listen("new_email", (raw) => this.onMail(JSON.parse(raw))),
        this.listen("flags_changed", (raw) => this.onFlags(JSON.parse(raw))),
        this.listen("rule_changed", (raw) => {
          const id = JSON.parse(raw)?.id;
          for (const target of this.rules.get(id) ?? []) this.invalidate(target, "rule_changed");
        }),
      ];
    return () => {
      if (!group.listeners.delete(listener) || group.listeners.size) return;
      this.indexGroup(group, false);
      group.pending.clear();
      this.pending.delete(group);
      if (!this.rules.size) for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe();
    };
  }

  private indexGroup(group: Audience, add: boolean) {
    index(this.rules, group.rule.id, group, add);
    for (const id of group.accounts) {
      index(this.accounts, id, group, add);
      if (!group.deliveries) index(this.unscoped, id, group, add);
    }
    for (const hash of group.deliveries ?? []) index(this.deliveries, hash, group, add);
  }

  private invalidate(group: Audience, event: "revalidate" | "rule_changed") {
    group.revision++;
    group.pending.clear();
    this.pending.delete(group);
    for (const l of group.listeners) l.invalidate(event);
  }

  private onFlags(evt: {
    removed?: boolean;
    reconnected?: boolean;
    accountIds?: string[];
    deliveries?: string[];
  }) {
    if (evt.reconnected) {
      for (const groups of this.rules.values())
        for (const group of groups) this.invalidate(group, "revalidate");
      return;
    }
    if (!evt.removed || !Array.isArray(evt.accountIds)) return;
    const targets = new Set<Audience>();
    // Older workers, large deletions and messages without a delivery header
    // deliberately fall back to revalidating every rule for the mailbox.
    const hashes =
      Array.isArray(evt.deliveries) &&
      evt.deliveries.length &&
      evt.deliveries.every((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h))
        ? evt.deliveries
        : null;
    const byAccount = hashes ? this.unscoped : this.accounts;
    for (const id of evt.accountIds)
      for (const group of byAccount.get(id) ?? []) targets.add(group);
    if (hashes)
      for (const hash of hashes)
        for (const group of this.deliveries.get(hash) ?? [])
          if (evt.accountIds.some((id) => group.accounts.has(id))) targets.add(group);
    for (const group of targets) this.invalidate(group, "revalidate");
  }

  private onMail(evt: NewEmailEvent) {
    if (!evt?.emailId || !evt.accountId) return;
    const collect = (group: Audience) => {
      if (!group.accounts.has(evt.accountId)) return;
      if (group.rule.sourceEmailId && group.rule.sourceEmailId !== evt.emailId) return;
      if (group.pending.size >= 200 && !group.pending.has(evt.emailId)) {
        // A very large burst outgrew the visible mail window. Request a fresh
        // authorised snapshot without forwarding the event's identity or body.
        this.invalidate(group, "revalidate");
        return;
      }
      group.pending.set(evt.emailId, evt);
      if (!group.busy) this.pending.add(group);
    };
    const byAccount = evt.delivery ? this.unscoped : this.accounts;
    for (const group of byAccount.get(evt.accountId) ?? []) collect(group);
    if (evt.delivery) for (const group of this.deliveries.get(evt.delivery) ?? []) collect(group);
    this.schedule();
  }

  private schedule() {
    if (!this.pending.size || this.scheduled || this.running >= 2) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      while (this.running < 2 && this.pending.size) {
        const group = this.pending.values().next().value!;
        this.pending.delete(group);
        this.running++;
        group.busy = true;
        void this.flush(group).finally(() => {
          this.running--;
          group.busy = false;
          if (group.pending.size && group.listeners.size) this.pending.add(group);
          this.schedule();
        });
      }
    });
  }

  private async flush(group: Audience) {
    const revision = group.revision;
    const batch = group.pending;
    group.pending = new Map();
    try {
      const visible = await this.visibleIds(group.rule);
      if (revision !== group.revision || !group.listeners.size) return;
      if (!visible) return this.invalidate(group, "rule_changed");
      for (const [id, evt] of batch)
        if (visible.has(id)) for (const l of group.listeners) l.message(evt);
    } catch {
      // Never publish an unverified message. Reconnect and periodic reads
      // provide a fresh snapshot after a database interruption.
    }
  }
}
