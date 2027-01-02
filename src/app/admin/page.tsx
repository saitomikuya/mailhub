import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getAdminSession, hasAdminUser } from "@/lib/auth";
import { isValidUuid } from "@/lib/http";
import { getEmailDetail, getEmailListPage, getInboxAccounts } from "@/lib/inbox-data";
import { AdminInboxClient } from "@/components/inbox/inbox-client";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 30;

export default async function AdminInboxPage({
  searchParams,
}: {
  searchParams: Promise<{ accountId?: string | string[]; mail?: string | string[] }>;
}) {
  const session = await getAdminSession();
  if (!session) redirect((await hasAdminUser()) ? "/login" : "/setup");

  const params = await searchParams;
  const rawAccountId = typeof params.accountId === "string" ? params.accountId : "";
  const rawMailId = typeof params.mail === "string" ? params.mail : "";
  const accountId = isValidUuid(rawAccountId) ? rawAccountId : "";
  const mailId = isValidUuid(rawMailId) ? rawMailId : "";

  const qs = new URLSearchParams({ page: "1", pageSize: String(PAGE_SIZE) });
  if (accountId) qs.set("accountId", accountId);

  const [initialAccounts, initialList, initialDetail] = await Promise.all([
    getInboxAccounts(accountId),
    getEmailListPage(accountId ? { accountId } : {}, 1, PAGE_SIZE),
    mailId ? getEmailDetail(mailId) : Promise.resolve(null),
  ]);

  return (
    <Suspense>
      <AdminInboxClient
        initialAccounts={initialAccounts}
        initialList={initialList}
        initialListKey={qs.toString()}
        initialDetail={initialDetail}
      />
    </Suspense>
  );
}
