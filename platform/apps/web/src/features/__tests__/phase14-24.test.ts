import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { evaluateFeaturePolicy, getStore, invalidateFeaturePolicyCache, resolveEffectivePlan } from "@getlayers/db";
import { AppError, isAppError } from "@getlayers/shared";

import { ensureExtensionSeed } from "@/features/bootstrap";
import { checkFeature, runSimulation } from "@/features/entitlements/engine";
import {
  chargeAiEditCredits,
  getCreditBalance,
  grantCredits,
  listCreditLedger,
  reverseLedgerEntry,
  spendCredits,
} from "@/features/credits/credits";
import { listOrgRedemptions, redeemCoupon, reverseCouponRedemption } from "@/features/coupons/coupons";
import { upsertCouponCode } from "@/features/admin/control";
import {
  attributeReferral,
  convertReferral,
  ensureReferralCode,
  recordReferralClick,
} from "@/features/referrals/referrals";
import {
  connectWithApiKey,
  createConnectorWorkflow,
  executeConnectorAction,
  handleConnectorWebhook,
  listConnectorProviders,
  startConnectorOAuth,
} from "@/features/connectors/connectors";
import { checkDomainAvailability, listManagedDomains } from "@/features/domains/domains";
import { assertDeploymentGates } from "@/features/deployments/gates";
import { getFinanceReport, reconcileFinance } from "@/features/admin/finance";

let tempDir = "";

function suffix(): string {
  return randomUUID().slice(0, 8);
}

async function expectAppError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(isAppError(error)).toBe(true);
    return error as AppError;
  }
  throw new Error("Expected the operation to fail closed with an AppError.");
}

async function createOrg(plan: "free" | "pro" | "enterprise"): Promise<string> {
  const store = getStore();
  const id = `test-org-${suffix()}`;
  const now = new Date().toISOString();
  await store.insertRow("organizations", {
    id,
    clerk_org_id: null,
    name: `Test Workspace ${id.slice(-4)}`,
    slug: `test-${id.slice(-8)}`,
    plan,
    plan_status: "active",
    plan_source: "test",
    plan_current_period_end: null,
    suspended_at: null,
    created_at: now,
    updated_at: now,
  });
  await store.materializeEntitlements(id, plan);
  return id;
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-test-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.CONNECTOR_VAULT_KEY;
  delete process.env.GITHUB_WEBHOOK_SECRET;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.CONNECTOR_WEBHOOK_SECRET;
  delete process.env.NAMECHEAP_API_USER;
  delete process.env.NAMECHEAP_API_KEY;
  delete process.env.NAMECHEAP_USERNAME;
  delete process.env.PORKBUN_API_KEY;
  delete process.env.PORKBUN_SECRET_API_KEY;
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.DEFAULT_REGISTRAR;
  for (const key of ["GITHUB", "VERCEL", "SUPABASE", "CLOUDFLARE"]) {
    delete process.env[`CONNECTOR_${key}_CLIENT_ID`];
    delete process.env[`CONNECTOR_${key}_CLIENT_SECRET`];
  }
  await ensureExtensionSeed();
});

afterAll(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Phase 17 feature policy precedence and simulator parity", () => {
  it("applies kill switch > revocation > user override > workspace override > plan policy and matches the simulator", async () => {
    const store = getStore();
    const featureKey = `test_feature_${suffix()}`;
    await store.insertRow("feature_definitions", {
      feature_key: featureKey,
      name: "Test Feature",
      module: "test",
      category: "test",
      default_enabled: true,
      default_status: "enabled",
      active: true,
      version: 1,
    });
    await store.insertRow("feature_plan_policies", { feature_key: featureKey, plan_key: "free", enabled: false, limit_value: 0, config: {} });
    await store.insertRow("feature_plan_policies", { feature_key: featureKey, plan_key: "enterprise", enabled: true, limit_value: null, config: {} });
    const orgId = await createOrg("free");
    const userId = `user-${suffix()}`;

    invalidateFeaturePolicyCache();
    let decision = await evaluateFeaturePolicy(store, { orgId, featureKey });
    expect(decision.allowed).toBe(false);
    expect(decision.source).toBe("plan_policy");

    // Simulator parity without overrides: identical decision to production enforcement.
    const simulated = await runSimulation({ orgId, featureKey });
    expect(simulated.effectiveAccess).toBe(decision.allowed);
    expect(simulated.decision.source).toBe(decision.source);
    expect(simulated.appliedEntitlement.limit).toBe(decision.limit);
    expect((await expectAppError(checkFeature({ orgId, featureKey }))).code).toBe("FEATURE_RESTRICTED");

    // Workspace override enables it and beats the plan policy.
    const wsOverride = await store.insertRow("feature_workspace_overrides", { org_id: orgId, feature_key: featureKey, enabled: true, limit_value: 5 });
    invalidateFeaturePolicyCache();
    decision = await evaluateFeaturePolicy(store, { orgId, featureKey });
    expect(decision.allowed).toBe(true);
    expect(decision.source).toBe("workspace_override");
    expect(decision.limit).toBe(5);

    // User override disables it and beats the workspace override.
    const userOverride = await store.insertRow("feature_user_overrides", { org_id: orgId, user_id: userId, feature_key: featureKey, enabled: false, limit_value: null });
    invalidateFeaturePolicyCache();
    decision = await evaluateFeaturePolicy(store, { orgId, featureKey, userId });
    expect(decision.allowed).toBe(false);
    expect(decision.source).toBe("user_override");
    expect((await expectAppError(checkFeature({ orgId, featureKey, userId }))).code).toBe("FEATURE_RESTRICTED");

    // Admin revocation beats user and workspace overrides.
    await store.insertRow("entitlement_revocations", { org_id: orgId, user_id: userId, feature_key: featureKey, reason: "test revocation" });
    invalidateFeaturePolicyCache();
    decision = await evaluateFeaturePolicy(store, { orgId, featureKey, userId });
    expect(decision.allowed).toBe(false);
    expect(decision.source).toBe("admin_restriction");

    // Platform kill switch beats everything, including workspace override.
    const rollout = await store.insertRow("feature_rollouts", { feature_key: featureKey, status: "kill_switch", rollout_pct: 0 });
    invalidateFeaturePolicyCache();
    decision = await evaluateFeaturePolicy(store, { orgId, featureKey });
    expect(decision.allowed).toBe(false);
    expect(decision.source).toBe("emergency_disable");

    // Rolling out to 0% keeps it disabled; 100% restores normal precedence.
    await store.updateRows("feature_rollouts", { id: rollout.id }, { status: "enabled", rollout_pct: 0 });
    invalidateFeaturePolicyCache();
    decision = await evaluateFeaturePolicy(store, { orgId, featureKey });
    expect(decision.allowed).toBe(false);
    expect(decision.source).toBe("emergency_disable");
    await store.updateRows("feature_rollouts", { id: rollout.id }, { status: "enabled", rollout_pct: 100 });
    invalidateFeaturePolicyCache();
    decision = await evaluateFeaturePolicy(store, { orgId, featureKey });
    expect(decision.allowed).toBe(true);
    expect(decision.source).toBe("workspace_override");

    // Simulated overrides are never persisted and layer on the exact evaluator.
    const simDenied = await runSimulation({ orgId, featureKey, simulatedOverrides: { platformDisabled: true } });
    expect(simDenied.decision.allowed).toBe(false);
    expect(simDenied.decision.source).toBe("emergency_disable");
    const cleanFreeOrg = await createOrg("free");
    const simAllowed = await runSimulation({ orgId: cleanFreeOrg, featureKey, simulatedOverrides: { planEnabled: true, planLimit: 2 } });
    expect(simAllowed.decision.allowed).toBe(true);
    expect(simAllowed.decision.source).toBe("plan_policy");
    expect(simAllowed.decision.limit).toBe(2);
    // Live state unchanged after simulation (no persisted override on the clean org).
    invalidateFeaturePolicyCache();
    expect((await evaluateFeaturePolicy(store, { orgId: cleanFreeOrg, featureKey })).allowed).toBe(false);
    expect((await evaluateFeaturePolicy(store, { orgId, featureKey })).allowed).toBe(true);

    // Cleanup row ids exist (keeps reference to created rows).
    expect(wsOverride.id).toBeTruthy();
    expect(userOverride.id).toBeTruthy();
  });

  it("resolves subscription overrides as the effective plan without mutating orgs.plan", async () => {
    const store = getStore();
    const orgId = await createOrg("free");
    const featureKey = `test_plan_${suffix()}`;
    await store.insertRow("feature_definitions", { feature_key: featureKey, name: "Plan Test", module: "test", category: "test", default_enabled: true, default_status: "enabled", active: true, version: 1 });
    await store.insertRow("feature_plan_policies", { feature_key: featureKey, plan_key: "free", enabled: false, limit_value: 0, config: {} });
    await store.insertRow("feature_plan_policies", { feature_key: featureKey, plan_key: "enterprise", enabled: true, limit_value: 99, config: {} });
    const before = await resolveEffectivePlan(store, orgId);
    expect(before.effectivePlan).toBe("free");

    await store.insertRow("subscription_overrides", {
      org_id: orgId,
      plan_key: "enterprise",
      reason: "test override",
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      created_by: "test-admin",
    });
    const after = await resolveEffectivePlan(store, orgId);
    expect(after.effectivePlan).toBe("enterprise");
    expect(after.orgPlan).toBe("free");
    const org = await store.requireOrg(orgId);
    expect(org.plan).toBe("free");
    invalidateFeaturePolicyCache();
    const decision = await checkFeature({ orgId, featureKey });
    expect(decision.allowed).toBe(true);
    expect(decision.currentPlan).toBe("enterprise");
    expect(decision.limit).toBe(99);

    // Expired override is ignored.
    const expiredOrg = await createOrg("free");
    await store.insertRow("subscription_overrides", {
      org_id: expiredOrg,
      plan_key: "enterprise",
      reason: "expired",
      expires_at: new Date(Date.now() - 1000).toISOString(),
      created_by: "test-admin",
    });
    expect((await resolveEffectivePlan(store, expiredOrg)).effectivePlan).toBe("free");
  });
});

describe("Phase 14 atomic credits, append-only ledger and reversals", () => {
  it("serializes concurrent spending so available credits can never be overspent", async () => {
    const orgId = await createOrg("pro");
    const userId = `user-${suffix()}`;
    const operationId = `grant:${suffix()}`;
    const granted = await grantCredits({
      orgId,
      userId,
      amount: 100,
      source: "test_grant",
      walletType: "plan_credits",
      operationType: "grant",
      operationId,
    });
    expect(granted.idempotent).toBe(false);
    // Idempotent replay does not double-credit.
    const replay = await grantCredits({
      orgId,
      userId,
      amount: 100,
      source: "test_grant",
      walletType: "plan_credits",
      operationType: "grant",
      operationId,
    });
    expect(replay.idempotent).toBe(true);
    expect(replay.ledgerId).toBe(granted.ledgerId);
    expect((await getCreditBalance(orgId, userId)).available).toBe(100);

    // Separate clean org for the contention test.
    const org2 = await createOrg("pro");
    const user2 = `user-${suffix()}`;
    await grantCredits({ orgId: org2, userId: user2, amount: 100, source: "test_grant", walletType: "plan_credits", operationType: "grant", operationId: `grant:${suffix()}` });
    const attempts = Array.from({ length: 10 }, (_, index) =>
      spendCredits({
        orgId: org2,
        userId: user2,
        amount: 30,
        operationType: "ai_edit",
        operationId: `concurrent-${index}-${suffix()}`,
      }).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
    );
    const results = await Promise.all(attempts);
    const successes = results.filter((r) => r.ok).length;
    const failures = results.filter((r) => !r.ok);
    expect(successes).toBe(3);
    expect(failures).toHaveLength(7);
    for (const failure of failures) {
      if (!failure.ok) {
        expect(isAppError(failure.error)).toBe(true);
        expect((failure.error as AppError).code).toBe("CREDITS_INSUFFICIENT");
      }
    }
    const balance = await getCreditBalance(org2, user2);
    expect(balance.available).toBe(10);
    expect(balance.reserved).toBe(0);
    expect(balance.total).toBe(10);

    const allocations = await getStore().list<Record<string, unknown>>("credit_wallet_allocations", { org_id: org2 }, { limit: 100 });
    for (const allocation of allocations) {
      expect(Number(allocation.balance ?? 0)).toBeGreaterThanOrEqual(0);
    }
    const ledger = await listCreditLedger(org2, { limit: 100 });
    const ledgerSum = ledger.reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    expect(ledgerSum).toBe(10);
  }, 20_000);

  it("reverses with a compensating append-only entry and is idempotent", async () => {
    const orgId = await createOrg("pro");
    const userId = `user-${suffix()}`;
    await grantCredits({ orgId, userId, amount: 100, source: "test_grant", walletType: "plan_credits", operationType: "grant", operationId: `grant:${suffix()}` });
    await spendCredits({ orgId, userId, amount: 30, operationType: "ai_edit", operationId: `spend:${suffix()}` });
    const ledgerBefore = await listCreditLedger(orgId, { limit: 100 });
    const spendEntry = ledgerBefore.find((row) => row.operation_type === "ai_edit");
    expect(spendEntry).toBeTruthy();
    const originalSnapshot = JSON.stringify(spendEntry);

    const reversal = await reverseLedgerEntry({ orgId, ledgerId: String(spendEntry?.id), reason: "test refund", createdBy: "test-admin" });
    expect(reversal.amount).toBe(30);
    const ledgerAfter = await listCreditLedger(orgId, { limit: 100 });
    expect(ledgerAfter.length).toBe(ledgerBefore.length + 1);
    const originalAfter = ledgerAfter.find((row) => String(row.id) === String(spendEntry?.id));
    expect(JSON.stringify(originalAfter)).toBe(originalSnapshot);
    const reversalRow = ledgerAfter.find((row) => String(row.id) === reversal.reversalLedgerId);
    expect(reversalRow?.reverses_ledger_id).toBe(String(spendEntry?.id));
    expect(Number(reversalRow?.amount)).toBe(30);
    expect((await getCreditBalance(orgId, userId)).available).toBe(100);

    // Second reversal is idempotent and does not add another row or credit.
    const second = await reverseLedgerEntry({ orgId, ledgerId: String(spendEntry?.id), reason: "duplicate request", createdBy: "test-admin" });
    expect(second.idempotent).toBe(true);
    expect(second.reversalLedgerId).toBe(reversal.reversalLedgerId);
    expect((await listCreditLedger(orgId, { limit: 100 })).length).toBe(ledgerAfter.length);
    expect((await getCreditBalance(orgId, userId)).available).toBe(100);
  });

  it("handles concurrent coupon redemption atomically and reverses via compensating entry", async () => {
    const code = `TEST-${suffix().toUpperCase()}`;
    const coupon = await upsertCouponCode({
      actorUserId: "test-admin",
      code,
      type: "credits",
      value: 50,
      globalLimit: 1,
      perUserLimit: 1,
      currency: "INR",
      modelIds: [],
      firstPurchaseOnly: false,
      autoApply: false,
      status: "active",
    });
    const orgA = await createOrg("pro");
    const orgB = await createOrg("pro");
    const userA = `user-${suffix()}`;
    const userB = `user-${suffix()}`;
    const results = await Promise.allSettled([
      redeemCoupon({ orgId: orgA, userId: userA, code, orderId: `order-a-${suffix()}` }),
      redeemCoupon({ orgId: orgB, userId: userB, code, orderId: `order-b-${suffix()}` }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const rejection = rejected[0];
    if (rejection && rejection.status === "rejected") {
      expect(isAppError(rejection.reason)).toBe(true);
      expect((rejection.reason as AppError).code).toBe("COUPON_EXHAUSTED");
    }
    const stored = await getStore().getOne<Record<string, unknown>>("coupon_codes", { id: coupon.id });
    expect(Number(stored?.redeemed_count)).toBe(1);
    const redemptions = await getStore().list<Record<string, unknown>>("coupon_redemptions", { coupon_id: coupon.id }, { limit: 10 });
    expect(redemptions).toHaveLength(1);
    const winner = fulfilled[0];
    if (winner && winner.status === "fulfilled") {
      const redemption = redemptions[0];
      const winnerOrg = String(redemption?.org_id ?? "");
      expect(redemption?.id).toBe(winner.value.redemptionId);
      expect(winnerOrg.length).toBeGreaterThan(0);
      expect((await getCreditBalance(winnerOrg, null)).total).toBe(50);
      const reversal = await reverseCouponRedemption({ orgId: winnerOrg, redemptionId: winner.value.redemptionId, reason: "test reversal", actorUserId: "test-admin" });
      expect(reversal.reversalId).toBeTruthy();
      expect(reversal.ledgerId).toBeTruthy();
      expect((await getCreditBalance(winnerOrg, null)).total).toBe(0);
      const storedAfter = await getStore().getOne<Record<string, unknown>>("coupon_codes", { id: coupon.id });
      expect(Number(storedAfter?.redeemed_count)).toBe(0);
      const orgRedemptions = await listOrgRedemptions(winnerOrg, 10);
      expect(orgRedemptions[0]?.status).toBe("reversed");
    }
  }, 20_000);
});

describe("Phase 16 referrals: attribution and risk controls", () => {
  it("rejects self-referral, keeps first-touch attribution, rewards approved conversions and holds risky ones", async () => {
    const store = getStore();
    const referrerOrg = await createOrg("pro");
    const referrerUser = `referrer-${suffix()}`;
    const code = await ensureReferralCode(referrerOrg, referrerUser);
    const click = await recordReferralClick({ code: code.code, ip: "203.0.113.10", userAgent: "vitest", fingerprint: "fp-test" });
    expect(click.recorded).toBe(true);

    // Self-referral is rejected.
    const selfError = await expectAppError(attributeReferral({ code: code.code, referredOrgId: referrerOrg, referredUserId: referrerUser }));
    expect(["VALIDATION_ERROR", "NOT_FOUND"]).toContain(selfError.code);

    const referredOrg = await createOrg("free");
    const referredUser = `referred-${suffix()}`;
    const first = await attributeReferral({ code: code.code, referredOrgId: referredOrg, referredUserId: referredUser, referredEmail: "buyer@example.com" });
    expect(first.status).toBe("pending");
    // First-touch policy returns the same attribution on a repeated claim.
    const second = await attributeReferral({ code: code.code, referredOrgId: referredOrg, referredUserId: referredUser, referredEmail: "buyer@example.com" });
    expect(second.attributionId).toBe(first.attributionId);

    const orderId = `order-${suffix()}`;
    const approved = await convertReferral({ referredOrgId: referredOrg, referredUserId: referredUser, referredEmail: "buyer@example.com", orderId, revenue: 2499 });
    expect(approved.status).toBe("approved");
    expect(approved.risk.outcome).toBe("approved");
    expect(approved.rewards.length).toBeGreaterThan(0);
    expect((await getCreditBalance(referrerOrg, null)).total).toBeGreaterThanOrEqual(500);
    // Duplicate order is idempotent and does not double-pay.
    const duplicate = await convertReferral({ referredOrgId: referredOrg, referredUserId: referredUser, orderId, revenue: 2499 });
    expect(duplicate.conversionId).toBe(approved.conversionId);
    expect((await getCreditBalance(referrerOrg, null)).total).toBe(500);

    // A conversion where the referred user is the referrer is held for fraud review and not rewarded.
    const riskyOrg = await createOrg("enterprise");
    await attributeReferral({ code: code.code, referredOrgId: riskyOrg, referredUserId: referrerUser, referredEmail: "same@example.com" });
    const beforeRewards = await store.list<Record<string, unknown>>("referral_rewards", { org_id: referrerOrg }, { limit: 100 });
    const held = await convertReferral({ referredOrgId: riskyOrg, referredUserId: referrerUser, referredEmail: "same@example.com", orderId: `risk-${suffix()}`, revenue: 999 });
    expect(held.status).toBe("held");
    expect(held.risk.outcome).toBe("held");
    expect(held.risk.reasons).toContain("self_referral_same_user");
    expect(held.rewards).toHaveLength(0);
    const afterRewards = await store.list<Record<string, unknown>>("referral_rewards", { org_id: referrerOrg }, { limit: 100 });
    expect(afterRewards.length).toBe(beforeRewards.length);

    // Conversion without any attribution fails closed.
    const orphanOrg = await createOrg("free");
    const orphanError = await expectAppError(convertReferral({ referredOrgId: orphanOrg, referredUserId: "someone", orderId: `orphan-${suffix()}`, revenue: 100 }));
    expect(orphanError.code).toBe("NOT_FOUND");
  });
});

describe("Phase 18 connectors fail closed", () => {
  it("never displays adapter-less providers as active and rejects unconfigured providers", async () => {
    const store = getStore();
    const key = `slack-${suffix()}`;
    await store.insertRow("connector_providers", {
      key,
      name: "Slack test",
      category: "Communication",
      description: "No adapter shipped",
      auth_methods: ["oauth"],
      capabilities: ["read"],
      required_scopes: [],
      plan_availability: ["pro"],
      status: "active",
      docs_url: "",
      adapter_version: "0.0.0",
    });
    const providers = await listConnectorProviders();
    const provider = providers.find((item) => item.key === key);
    expect(provider?.adapterAvailable).toBe(false);
    expect(provider?.status).toBe("coming_soon");
    // Catalog providers with real adapters are active.
    expect(providers.find((item) => item.key === "github")?.status).toBe("active");

    const orgId = await createOrg("pro");
    const error = await expectAppError(connectWithApiKey({ orgId, userId: "u1", providerKey: key, apiKey: "irrelevant" }));
    expect(error.code).toBe("CONNECTOR_NOT_CONFIGURED");
  });

  it("fails closed on rejected credentials, missing OAuth config, invalid webhooks, unaudited execution and missing vault key", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })) as typeof fetch;
    try {
      const orgId = await createOrg("pro");
      const rejected = await expectAppError(connectWithApiKey({ orgId, userId: "u1", providerKey: "github", apiKey: "invalid-token" }));
      expect(["PROVIDER_ERROR", "CONNECTOR_AUTH_REQUIRED"]).toContain(rejected.code);
      const stored = await getStore().list<Record<string, unknown>>("user_connector_connections", { org_id: orgId }, { limit: 10 });
      expect(stored).toHaveLength(0);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const orgId = await createOrg("pro");
    const oauthError = await expectAppError(startConnectorOAuth({ orgId, userId: "u1", providerKey: "github", redirectUri: "http://localhost:3000/api/connectors/oauth/callback" }));
    expect(oauthError.code).toBe("CONNECTOR_NOT_CONFIGURED");

    const missingSecret = await expectAppError(handleConnectorWebhook({ provider: "github", rawBody: "{}", signature: "sha256=deadbeef" }));
    expect(missingSecret.code).toBe("CONNECTOR_NOT_CONFIGURED");
    process.env.GITHUB_WEBHOOK_SECRET = "test-webhook-secret";
    try {
      const badSig = await expectAppError(handleConnectorWebhook({ provider: "github", rawBody: "{}", signature: "sha256=deadbeef" }));
      expect(badSig.code).toBe("INVALID_SIGNATURE");
    } finally {
      delete process.env.GITHUB_WEBHOOK_SECRET;
    }

    // Revoked connections cannot execute.
    const connection = await getStore().insertRow("user_connector_connections", {
      org_id: orgId,
      user_id: "u1",
      provider_key: "github",
      status: "revoked",
    });
    const revokedError = await expectAppError(executeConnectorAction({ orgId, userId: "u1", connectionId: String(connection.id), action: "list_repos" }));
    expect(revokedError.code).toBe("CONNECTOR_AUTH_REQUIRED");

    // A connected row without stored credentials fails closed.
    const conn2 = await getStore().insertRow("user_connector_connections", { org_id: orgId, user_id: "u1", provider_key: "github", status: "connected" });
    const noCredRef = await expectAppError(executeConnectorAction({ orgId, userId: "u1", connectionId: String(conn2.id), action: "list_repos" }));
    expect(noCredRef.code).toBe("CONNECTOR_AUTH_REQUIRED");
    // With a credential reference present but no vault key, reading credentials fails closed.
    await getStore().insertRow("connector_credential_references", {
      org_id: orgId,
      connection_id: conn2.id,
      provider_key: "github",
      key_id: "default",
      ciphertext: "dummy",
      iv: "dummy",
      auth_tag: "dummy",
      scope: "workspace",
    });
    const noVault = await expectAppError(executeConnectorAction({ orgId, userId: "u1", connectionId: String(conn2.id), action: "list_repos" }));
    expect(noVault.code).toBe("CONNECTOR_NOT_CONFIGURED");
  });

  it("builds workflows from real org connections and rejects unknown connections or actions", async () => {
    const store = getStore();
    const orgId = await createOrg("pro");
    const connection = await store.insertRow("user_connector_connections", {
      org_id: orgId,
      user_id: "u1",
      provider_key: "github",
      status: "connected",
    });
    const workflow = await createConnectorWorkflow({
      orgId,
      userId: "u1",
      name: "List repos workflow",
      trigger: { type: "manual" },
      steps: [{ connectionId: connection.id, action: "list_repos", input: {} }],
    });
    const steps = workflow.steps as Array<Record<string, unknown>>;
    expect(steps).toHaveLength(1);
    expect(steps[0]?.providerKey).toBe("github");
    expect(steps[0]?.connectionId).toBe(String(connection.id));

    const missingConnection = await expectAppError(
      createConnectorWorkflow({ orgId, name: "Bad link", trigger: { type: "manual" }, steps: [{ connectionId: "does-not-exist", action: "list_repos", input: {} }] }),
    );
    expect(missingConnection.code).toBe("VALIDATION_ERROR");
    const badAction = await expectAppError(
      createConnectorWorkflow({ orgId, userId: "u1", name: "Bad action", trigger: { type: "manual" }, steps: [{ connectionId: connection.id, action: "drop_database", input: {} }] }),
    );
    expect(badAction.code).toBe("VALIDATION_ERROR");
  });
});

describe("Phase 19 managed domains: status computed only from real state", () => {
  it("never marks a domain active or production ready without verification, DNS and certificate", async () => {
    const store = getStore();
    const orgId = await createOrg("pro");
    const domain = `www.test-${suffix()}.example.com`;
    const custom = await store.insertRow("custom_domains", {
      org_id: orgId,
      project_id: `project-${suffix()}`,
      domain,
      verification_status: "pending",
      cname_target: "sites.abhihideveloper.local",
      verified_at: null,
      ssl_status: "pending",
    });
    const initial = await listManagedDomains(orgId);
    const item = initial.find((d) => d.customDomainId === String(custom.id));
    expect(item?.status).toBe("pending_verification");
    expect(item?.productionReady).toBe(false);

    const registered = await store.insertRow("registered_domains", {
      org_id: orgId,
      domain,
      registrar_key: "cloudflare-registrar",
      status: "active",
      metadata: { custom_domain_id: custom.id, dns_status: "propagated" },
    });
    await store.updateRows("custom_domains", { id: custom.id }, { verification_status: "verified", ssl_status: "pending" });
    await store.insertRow("domain_verification_records", { org_id: orgId, domain_id: registered.id, token: "tok", method: "txt", status: "verified" });
    await store.insertRow("domain_assignments", { org_id: orgId, custom_domain_id: custom.id, domain_id: registered.id, project_id: custom.project_id, status: "active" });
    let current = (await listManagedDomains(orgId)).find((d) => d.customDomainId === String(custom.id));
    // Verified + propagated DNS but no certificate -> certificate pending, never active.
    expect(current?.status).toBe("certificate_pending");
    expect(current?.productionReady).toBe(false);
    expect(current?.sslStatus).toBe("pending");

    const certificate = await store.insertRow("domain_ssl_certificates", {
      org_id: orgId,
      domain_id: registered.id,
      common_name: domain,
      issuer: "test-ca",
      status: "active",
      expires_at: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
    });
    current = (await listManagedDomains(orgId)).find((d) => d.customDomainId === String(custom.id));
    expect(current?.status).toBe("active");
    expect(current?.productionReady).toBe(true);
    expect(current?.sslStatus).toBe("active");

    // Expired certificate can never remain active.
    await store.updateRows("domain_ssl_certificates", { id: certificate.id }, { expires_at: new Date(Date.now() - 60_000).toISOString() });
    current = (await listManagedDomains(orgId)).find((d) => d.customDomainId === String(custom.id));
    expect(current?.sslStatus).toBe("expired");
    expect(current?.productionReady).toBe(false);
    expect(current?.status).toBe("failed");

    // Registrar operations fail closed without credentials.
    const unavailable = await expectAppError(checkDomainAvailability({ domain: `buy-${suffix()}.example.com` }));
    expect(unavailable.code).toBe("PROVIDER_NOT_CONFIGURED");
  });
});

describe("Phase 20 deployments: maintenance and suspension gates fail closed", () => {
  it("blocks deployments during active maintenance windows and admin suspensions, and allows after they end/lift", async () => {
    const store = getStore();
    const orgId = await createOrg("pro");
    await expect(assertDeploymentGates(orgId)).resolves.toBeUndefined();

    const now = Date.now();
    const futureWindow = await store.insertRow("system_maintenance_windows", {
      starts_at: new Date(now + 60 * 60 * 1000).toISOString(),
      ends_at: new Date(now + 2 * 60 * 60 * 1000).toISOString(),
      reason: "future window",
      status: "scheduled",
    });
    await expect(assertDeploymentGates(orgId)).resolves.toBeUndefined();
    await store.updateRows("system_maintenance_windows", { id: futureWindow.id }, { status: "cancelled" });

    const activeWindow = await store.insertRow("system_maintenance_windows", {
      starts_at: new Date(now - 60 * 1000).toISOString(),
      ends_at: new Date(now + 60 * 60 * 1000).toISOString(),
      reason: "active window",
      status: "scheduled",
    });
    const windowError = await expectAppError(assertDeploymentGates(orgId));
    expect(windowError.code).toBe("FORBIDDEN");
    expect(windowError.status).toBe(503);
    await store.updateRows("system_maintenance_windows", { id: activeWindow.id }, { status: "cancelled" });

    const suspension = await store.insertRow("deployment_suspensions", {
      org_id: orgId,
      deployment_id: `dep-${suffix()}`,
      reason: "abuse hold",
      suspended_by: "test-admin",
      lifted_at: null,
    });
    const suspensionError = await expectAppError(assertDeploymentGates(orgId));
    expect(suspensionError.code).toBe("FORBIDDEN");
    expect(suspensionError.status).toBe(403);
    await store.updateRows("deployment_suspensions", { id: suspension.id }, { lifted_at: new Date().toISOString() });
    await expect(assertDeploymentGates(orgId)).resolves.toBeUndefined();
  });
});

describe("Phase 23 financial reports and reconciliation", () => {
  it("reconciles payments to invoices, detects missing invoices, repairs them and reports payments accurately", async () => {
    const store = getStore();
    const orgId = await createOrg("pro");
    const paymentId = `pay_test_${suffix()}`;
    const now = new Date().toISOString();
    await store.insertRow("subscriptions", {
      org_id: orgId,
      plan: "pro",
      status: "active",
      billing_cycle: "monthly",
      razorpay_payment_id: paymentId,
      razorpay_order_id: `order_test_${suffix()}`,
      razorpay_subscription_id: null,
      provider: "razorpay",
      current_period_start: now,
      current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      created_at: now,
      updated_at: now,
    });

    const check = await reconcileFinance({ actorUserId: "test-admin", repair: false });
    expect(check.discrepancies.some((d) => d.reference === paymentId && d.area === "payments_invoices")).toBe(true);
    expect(check.ok).toBe(false);

    const repaired = await reconcileFinance({ actorUserId: "test-admin", repair: true });
    expect(repaired.repaired).toBeGreaterThanOrEqual(1);
    expect(repaired.discrepancies.some((d) => d.reference === paymentId)).toBe(false);
    const invoice = await store.getOne<Record<string, unknown>>("billing_invoices", { provider_payment_id: paymentId });
    expect(invoice?.status).toBe("paid");
    expect(Number(invoice?.amount)).toBe(2499);

    const report = await getFinanceReport({ from: new Date(Date.now() - 60_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() });
    const row = report.payments.rows.find((r) => r.paymentId === paymentId);
    expect(row).toBeTruthy();
    expect(Number(row?.amountInr)).toBe(2499);
    expect(report.payments.grossInr).toBeGreaterThanOrEqual(2499);
    expect(report.payments.invoicedInr).toBeGreaterThanOrEqual(2499);
    expect(report.payments.byPlan.pro ?? 0).toBeGreaterThanOrEqual(2499);
  });
});

describe("Phase 14/17 AI credit charging and MCP feature gate", () => {
  it("charges one credit per AI edit, is idempotent and stops charging at zero without going negative", async () => {
    const orgId = await createOrg("pro");
    const userId = `ai-user-${suffix()}`;
    const first = await chargeAiEditCredits({ orgId, userId, operationId: "edit-1" });
    expect(first.charged).toBe(true);
    const afterFirst = await getCreditBalance(orgId, userId);
    // Pro plan seed grants 5000 plan credits, minus 1 for the AI edit.
    expect(afterFirst.total).toBe(4999);
    const editEntry = (await listCreditLedger(orgId, { limit: 20 })).find((row) => row.operation_type === "ai_edit");
    expect(Number(editEntry?.amount)).toBe(-1);

    // Spending everything leaves zero; the next AI edit is not charged and balance never goes negative.
    await spendCredits({ orgId, userId, amount: 4999, operationType: "test_drain", operationId: `drain:${suffix()}` });
    expect((await getCreditBalance(orgId, userId)).available).toBe(0);
    const denied = await chargeAiEditCredits({ orgId, userId, operationId: "edit-after-zero" });
    expect(denied.charged).toBe(false);
    const finalBalance = await getCreditBalance(orgId, userId);
    expect(finalBalance.total).toBe(0);
    expect(finalBalance.available).toBe(0);
  }, 20_000);

  it("enforces the mcp_access feature gate through the Phase 3 checkEntitlement delegation", async () => {
    const store = getStore();
    const freeOrg = await createOrg("free");
    const proOrg = await createOrg("pro");
    invalidateFeaturePolicyCache();

    const freeError = await expectAppError(store.checkEntitlement(freeOrg, "mcp_access", 1));
    expect(freeError.code).toBe("FEATURE_RESTRICTED");
    expect(freeError.status).toBe(403);

    const featureError = await expectAppError(checkFeature({ orgId: freeOrg, featureKey: "mcp_access", operation: "mcp:list_projects" }));
    expect(featureError.code).toBe("FEATURE_RESTRICTED");

    const proRow = await store.checkEntitlement(proOrg, "mcp_access", 1);
    expect(proRow.feature).toBe("mcp_access");
    const decision = await checkFeature({ orgId: proOrg, featureKey: "mcp_access", operation: "mcp:list_projects" });
    expect(decision.allowed).toBe(true);
    expect(decision.source).toBe("plan_policy");
    expect(decision.limit).toBe(1);
  });
});
