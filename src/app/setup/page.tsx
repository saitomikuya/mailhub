import { redirect } from "next/navigation";
import { getAdminSession, hasAdminUser } from "@/lib/auth";
import { AuthForm } from "@/components/auth-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "创建账号 · MailHub" };

export default async function Page() {
  if (await getAdminSession()) redirect("/admin");
  if (await hasAdminUser()) redirect("/login");
  return <AuthForm setup />;
}
