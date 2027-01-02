import { eq, sql } from "drizzle-orm";
import { getDb, withAccountLock } from "@/db";
import { accounts } from "@/db/schema";
import { isPermanentAuthError } from "@/lib/mail/backoff";
import type { IdleTarget } from "@/lib/mail/imap";
import { ProviderError, withProvider } from "@/lib/mail/provider-policy";
import { credentialGuard, decodeCredentials, providerFailure } from "@/lib/mail/sync";

export async function admitIdle(
  row: IdleTarget,
  connect: () => Promise<void>,
): Promise<void | "busy"> {
  const result = await withAccountLock(
    row.id,
    async () => {
      const [box] = await getDb()
        .select({
          status: accounts.status,
          authBlocked: accounts.authBlocked,
          lastError: accounts.lastError,
          retryAt: accounts.retryAt,
          credentialsEnc: accounts.credentialsEnc,
          pending: sql<boolean>`exists (select 1 from mail_sync_jobs
            where account_id=${row.id} and state in ('queued','running'))`,
        })
        .from(accounts)
        .where(eq(accounts.id, row.id));
      if (
        !box ||
        box.status !== "active" ||
        box.authBlocked ||
        isPermanentAuthError(box.lastError) ||
        JSON.stringify(decodeCredentials(box.credentialsEnc)) !== JSON.stringify(row.credentials)
      )
        return;
      // A queued poll can be between local attempts. Yield the slot to it
      // and recheck the account before any later attempt, including cooldown.
      if (box.pending) return "busy" as const;
      if (box.retryAt && box.retryAt.getTime() > Date.now()) return;
      const guard = credentialGuard(row.id, box.credentialsEnc);
      try {
        await withProvider(guard.context, connect);
      } catch (err) {
        // beforeRequest declined the handshake locally. Do not mark the
        // entire mailbox for retry or interfere with scheduled polling.
        if (err instanceof ProviderError && err.deferred) return "busy" as const;
        await providerFailure(row.id, guard.credentials(), err, "idle");
        throw err;
      }
    },
    true,
  );
  return result === null ? "busy" : result;
}
