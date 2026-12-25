import { requirePlatformAdminPage } from "@/lib/auth";
import { redirect } from "next/navigation";

export default async function AdminOrganizationsRedirect() {
  await requirePlatformAdminPage();
  redirect("/admin/orgs");
}
