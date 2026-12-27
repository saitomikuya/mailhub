import { redirect } from "next/navigation";
import { getAdminSession, hasAdminUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getAdminSession();
  if (session) redirect("/admin");
  redirect((await hasAdminUser()) ? "/login" : "/setup");
}
