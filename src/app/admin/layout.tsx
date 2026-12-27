import { redirect } from "next/navigation";
import { getAdminSession, hasAdminUser } from "@/lib/auth";
import { AdminNav } from "@/components/admin-nav";
import { ToastProvider } from "@/components/toast";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getAdminSession();
  if (!session) redirect((await hasAdminUser()) ? "/login" : "/setup");

  return (
    <ToastProvider>
      <div className="h-screen h-dvh flex flex-col overflow-hidden bg-[#f7f9fc]">
        <AdminNav username={session.user.username} />
        <main className="flex-1 min-h-0 overflow-hidden">{children}</main>
      </div>
    </ToastProvider>
  );
}
