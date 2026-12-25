import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { AdminBilling } from "@/components/admin/AdminBilling";
import { razorpayConfigured } from "@/lib/services/billing";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin · Billing" };

export default async function AdminBillingPage() {
  await requirePlatformAdminPage();
  const store = getStore();
  const [subscriptions, webhookEvents, dlq] = await Promise.all([store.listAllSubscriptions(), store.listWebhookEvents(50), store.listDlq(false)]);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Billing operations</h1>
          <p>Razorpay subscriptions and orders, webhook delivery health, the dead-letter queue and reconciliation. Nothing here trusts the browser for plan state.</p>
        </div>
      </div>
      <AdminBilling subscriptions={subscriptions} webhookEvents={webhookEvents} dlq={dlq} razorpayReady={razorpayConfigured()} />
    </>
  );
}
