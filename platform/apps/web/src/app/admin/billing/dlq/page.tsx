import { requirePlatformAdminPage } from "@/lib/auth";
import { redirect } from "next/navigation";

export default async function AdminDlqRedirect() {
  await requirePlatformAdminPage();
  redirect("/admin/billing#dlq");
}
