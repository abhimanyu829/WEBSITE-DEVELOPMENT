import { createHash, randomBytes } from "node:crypto";
import { getStore } from "@getlayers/db";
import { AppError, type JsonObject } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { ensureExtensionSeed, LOCAL_REFERRAL_PROGRAM } from "@/features/bootstrap";
import { grantCredits, reverseLedgerEntry } from "@/features/credits/credits";

export interface ReferralCodeRow {
  id: string;
  org_id: string;
  program_id?: string | null;
  user_id?: string | null;
  code: string;
  referral_url?: string | null;
  qr_svg?: string | null;
}

export interface ReferralProgramRow {
  id: string;
  name: string;
  status: string;
  attribution_policy: string;
  attribution_window_days: number;
  reward_scheme: string;
  risk_threshold: number;
  config?: Record<string, unknown>;
}

interface ReferralRuleRow {
  id: string;
  program_id?: string | null;
  name: string;
  scheme: string;
  reward_type: string;
  amount: number;
  commission_pct: number;
  min_qualifying_referrals: number;
  conditions?: Record<string, unknown>;
  active: boolean;
}

function shortCode(): string {
  return randomBytes(6).toString("base64url").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
}

function hash(value: string | null | undefined): string | null {
  if (!value) return null;
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function appUrl(): string {
  return readEnv("NEXT_PUBLIC_APP_URL") ?? readEnv("APP_URL") ?? "http://localhost:3000";
}

async function getDefaultProgram(): Promise<ReferralProgramRow> {
  const store = getStore();
  const existing = await store.getOne<ReferralProgramRow>("referral_programs", { status: "active" });
  if (existing) return existing;
  return { id: LOCAL_REFERRAL_PROGRAM, name: "Default referral program", status: "active", attribution_policy: "first_touch", attribution_window_days: 30, reward_scheme: "first_purchase", risk_threshold: 70 };
}

export async function ensureReferralCode(orgId: string, userId: string | null): Promise<ReferralCodeRow> {
  await ensureExtensionSeed();
  const store = getStore();
  const existing = await store.getOne<ReferralCodeRow>("referral_codes", { org_id: orgId, user_id: userId ?? "" });
  if (existing) return existing;
  const program = await getDefaultProgram();
  let code = shortCode();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const clash = await store.getOne("referral_codes", { code });
    if (!clash) break;
    code = shortCode();
  }
  const row = await store.insertRow("referral_codes", {
    org_id: orgId,
    user_id: userId,
    program_id: program.id,
    code,
    referral_url: `${appUrl()}/r/${code}`,
    qr_svg: null,
  });
  return row as unknown as ReferralCodeRow;
}

export async function recordReferralClick(input: { code: string; ip?: string | null; userAgent?: string | null; fingerprint?: string | null; metadata?: JsonObject }): Promise<{ recorded: boolean }> {
  await ensureExtensionSeed();
  const store = getStore();
  const normalized = input.code.trim().toUpperCase();
  const codeRow = await store.getOne<ReferralCodeRow>("referral_codes", { code: normalized });
  if (!codeRow) return { recorded: false };
  await store.insertRow("referral_click_events", {
    code: normalized,
    ip_hash: hash(input.ip),
    user_agent_hash: hash(input.userAgent),
    fingerprint: hash(input.fingerprint),
    metadata: { ...(input.metadata ?? {}), referrerOrgId: codeRow.org_id },
  });
  return { recorded: true };
}

const DISPOSABLE_EMAIL_DOMAINS = new Set(["mailinator.com", "tempmail.com", "10minutemail.com", "guerrillamail.com", "yopmail.com", "trashmail.com"]);

export interface RiskAssessment {
  score: number;
  reasons: string[];
  outcome: "approved" | "held";
}

async function assessReferralRisk(input: {
  orgId: string;
  conversionId: string;
  codeRow: ReferralCodeRow;
  referrerUserId: string | null;
  referredUserId: string | null;
  referredEmail?: string | null;
  attributionId?: string | null;
  threshold: number;
}): Promise<RiskAssessment> {
  const store = getStore();
  const reasons: string[] = [];
  let score = 0;
  if (input.referredUserId && input.referrerUserId && input.referredUserId === input.referrerUserId) {
    score += 100;
    reasons.push("self_referral_same_user");
  }
  if (input.orgId === input.codeRow.org_id) {
    score += 100;
    reasons.push("self_referral_same_workspace");
  }
  if (input.referredEmail) {
    const domain = input.referredEmail.split("@")[1]?.toLowerCase() ?? "";
    if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
      score += 40;
      reasons.push("disposable_email_domain");
    }
    const referrerProfile = input.referrerUserId ? await store.getProfile(input.referrerUserId) : null;
    const referrerDomain = referrerProfile?.email?.split("@")[1]?.toLowerCase();
    if (domain && referrerDomain && domain === referrerDomain) {
      score += 25;
      reasons.push("same_email_domain_as_referrer");
    }
  }
  if (!input.attributionId) {
    score += 20;
    reasons.push("no_attribution_record");
  }
  const allConversions = await store.list<Record<string, unknown>>("referral_conversions", { referrer_user_id: input.referrerUserId ?? "" }, { orderBy: "created_at", ascending: false, limit: 100 });
  const recent = allConversions.filter((row) => Date.now() - Date.parse(String(row.created_at ?? 0)) < 24 * 60 * 60 * 1000);
  if (recent.length >= 10) {
    score += 30;
    reasons.push("high_velocity_referrals_24h");
  }
  if (recent.length >= 3) {
    score += 10;
    reasons.push("multiple_referrals_24h");
  }
  const clicks = await store.list("referral_click_events", { code: input.codeRow.code }, { limit: 50 });
  if (clicks.length === 0) {
    score += 15;
    reasons.push("no_click_evidence");
  }
  const bounded = Math.min(score, 100);
  const outcome = bounded >= input.threshold ? "held" : "approved";
  await store.insertRow("referral_risk_assessments", {
    org_id: input.orgId,
    conversion_id: input.conversionId,
    referrer_user_id: input.referrerUserId,
    referred_user_id: input.referredUserId,
    score: bounded,
    reasons,
    outcome,
  });
  await store.updateRows("referral_conversions", { id: input.conversionId }, { risk_score: bounded });
  return { score: bounded, reasons, outcome };
}

export async function attributeReferral(input: {
  code: string;
  referredOrgId: string;
  referredUserId?: string | null;
  referredEmail?: string | null;
  metadata?: JsonObject;
}): Promise<{ attributionId: string; status: string }> {
  await ensureExtensionSeed();
  const store = getStore();
  const normalized = input.code.trim().toUpperCase();
  const codeRow = await store.getOne<ReferralCodeRow>("referral_codes", { code: normalized });
  if (!codeRow) throw new AppError("NOT_FOUND", "Referral code not found.", 404);
  if (codeRow.org_id === input.referredOrgId) throw new AppError("VALIDATION_ERROR", "You cannot refer your own workspace.", 400);
  const program = (await store.getOne<ReferralProgramRow>("referral_programs", { id: codeRow.program_id ?? LOCAL_REFERRAL_PROGRAM })) ?? (await getDefaultProgram());
  const existing = await store.list<Record<string, unknown>>("referral_attributions", { org_id: input.referredOrgId }, { orderBy: "created_at", ascending: false, limit: 10 });
  const now = Date.now();
  const active = existing.find((row) => row.status === "pending" && (!row.expires_at || Date.parse(String(row.expires_at)) > now));
  if (program.attribution_policy === "first_touch" && active) {
    return { attributionId: String(active.id), status: String(active.status) };
  }
  if (program.attribution_policy === "last_touch" && active) {
    await store.updateRows("referral_attributions", { id: active.id }, { status: "superseded" });
  }
  const expiresAt = new Date(now + Math.max(Number(program.attribution_window_days ?? 30), 1) * 24 * 60 * 60 * 1000).toISOString();
  const row = await store.insertRow("referral_attributions", {
    org_id: input.referredOrgId,
    referred_user_id: input.referredUserId ?? null,
    referred_email: input.referredEmail ?? null,
    code: normalized,
    program_id: program.id,
    status: "pending",
    expires_at: expiresAt,
    metadata: { ...(input.metadata ?? {}), referrerOrgId: codeRow.org_id, referrerUserId: codeRow.user_id ?? null },
  });
  return { attributionId: String(row.id), status: "pending" };
}

async function createReward(input: {
  orgId: string;
  conversionId: string;
  rule: ReferralRuleRow;
  beneficiaryUserId: string | null;
  beneficiaryType: "referrer" | "referred";
  amount: number;
  metadata?: JsonObject;
}): Promise<Record<string, unknown>> {
  const store = getStore();
  const reward = await store.insertRow("referral_rewards", {
    org_id: input.orgId,
    conversion_id: input.conversionId,
    rule_id: input.rule.id,
    beneficiary_user_id: input.beneficiaryUserId,
    beneficiary_type: input.beneficiaryType,
    reward_type: input.rule.reward_type,
    amount: input.amount,
    status: "approved",
    ledger_id: null,
    metadata: input.metadata ?? null,
  });
  await store.insertRow("referral_reward_events", { org_id: input.orgId, reward_id: reward.id, event_type: "created", metadata: { amount: input.amount, beneficiaryType: input.beneficiaryType } });
  if (input.rule.reward_type === "credits" && input.amount > 0) {
    const granted = await grantCredits({
      orgId: input.orgId,
      userId: input.beneficiaryUserId,
      amount: input.amount,
      source: "referral_reward",
      walletType: "promotional_credits",
      operationType: "referral_reward",
      operationId: `referral_reward:${String(reward.id)}`,
      metadata: { conversionId: input.conversionId, ruleId: input.rule.id, beneficiaryType: input.beneficiaryType },
    });
    await store.updateRows("referral_rewards", { id: reward.id }, { ledger_id: granted.ledgerId, status: "paid" });
    await store.insertRow("referral_reward_events", { org_id: input.orgId, reward_id: reward.id, event_type: "paid", metadata: { ledgerId: granted.ledgerId, credits: input.amount } });
    return { ...reward, ledger_id: granted.ledgerId, status: "paid" };
  }
  return reward;
}

/**
 * Records a qualifying conversion for an attributed workspace. Creates a
 * conversion, runs risk scoring, and issues rule-based rewards when approved.
 * High-risk conversions are held for admin review instead of paying out.
 */
export async function convertReferral(input: {
  referredOrgId: string;
  referredUserId: string | null;
  referredEmail?: string | null;
  orderId: string;
  revenue: number;
  currency?: string;
  code?: string | null;
  metadata?: JsonObject;
}): Promise<{ conversionId: string; status: string; risk: RiskAssessment; rewards: Array<Record<string, unknown>> }> {
  await ensureExtensionSeed();
  const store = getStore();
  const duplicate = await store.getOne<Record<string, unknown>>("referral_conversions", { org_id: input.referredOrgId, order_id: input.orderId });
  if (duplicate) {
    return {
      conversionId: String(duplicate.id),
      status: String(duplicate.status),
      risk: { score: Number(duplicate.risk_score ?? 0), reasons: [], outcome: duplicate.status === "approved" ? "approved" : "held" },
      rewards: await store.list<Record<string, unknown>>("referral_rewards", { conversion_id: duplicate.id }),
    };
  }
  const attributions = await store.list<Record<string, unknown>>("referral_attributions", { org_id: input.referredOrgId }, { orderBy: "created_at", ascending: false, limit: 20 });
  let attribution: Record<string, unknown> | undefined = attributions.find((row) => row.status === "pending" && (!row.expires_at || Date.parse(String(row.expires_at)) > Date.now()));
  if (!attribution && input.code) {
    const attributed = await attributeReferral({ code: input.code, referredOrgId: input.referredOrgId, referredUserId: input.referredUserId, referredEmail: input.referredEmail ?? null });
    attribution = await store.getOne<Record<string, unknown>>("referral_attributions", { id: attributed.attributionId }) ?? undefined;
  }
  if (!attribution) throw new AppError("NOT_FOUND", "No active referral attribution exists for this workspace.", 404);
  const codeRow = await store.getOne<ReferralCodeRow>("referral_codes", { code: String(attribution.code) });
  if (!codeRow) throw new AppError("NOT_FOUND", "Referral code not found.", 404);
  const program = (await store.getOne<ReferralProgramRow>("referral_programs", { id: codeRow.program_id ?? LOCAL_REFERRAL_PROGRAM })) ?? (await getDefaultProgram());
  const referrerUserId = codeRow.user_id ?? null;
  const conversion = await store.insertRow("referral_conversions", {
    org_id: input.referredOrgId,
    program_id: program.id,
    referred_org_id: input.referredOrgId,
    referred_user_id: input.referredUserId,
    attribution_id: attribution.id,
    referrer_user_id: referrerUserId,
    status: "pending",
    order_id: input.orderId,
    revenue: Math.max(input.revenue, 0),
    currency: input.currency ?? "INR",
    risk_score: 0,
    metadata: { ...(input.metadata ?? {}), code: codeRow.code },
  });
  const conversionId = String(conversion.id);
  const risk = await assessReferralRisk({
    orgId: input.referredOrgId,
    conversionId,
    codeRow,
    referrerUserId,
    referredUserId: input.referredUserId,
    referredEmail: input.referredEmail ?? null,
    attributionId: String(attribution.id),
    threshold: Number(program.risk_threshold ?? 70),
  });
  if (risk.outcome === "held") {
    await store.updateRows("referral_conversions", { id: conversionId }, { status: "held", metadata: { ...(input.metadata ?? {}), code: codeRow.code, riskReasons: risk.reasons } });
    return { conversionId, status: "held", risk, rewards: [] };
  }
  await store.updateRows("referral_conversions", { id: conversionId }, { status: "approved" });
  await store.updateRows("referral_attributions", { id: attribution.id }, { status: "converted" });
  const rules = await store.list<ReferralRuleRow>("referral_rules", { program_id: program.id, active: true }, { orderBy: "amount", ascending: false });
  const rewards: Array<Record<string, unknown>> = [];
  const referrerOrgId = codeRow.org_id;
  for (const rule of rules) {
    if (rule.reward_type === "credits" && Number(rule.amount) > 0) {
      rewards.push(await createReward({ orgId: referrerOrgId, conversionId, rule, beneficiaryUserId: referrerUserId, beneficiaryType: "referrer", amount: Math.trunc(Number(rule.amount)), metadata: { orderId: input.orderId, revenue: input.revenue } }));
      const refereeCredits = Number((rule.conditions ?? {}).referee_credits ?? 0);
      if (refereeCredits > 0 && input.referredUserId) {
        rewards.push(await createReward({ orgId: input.referredOrgId, conversionId, rule, beneficiaryUserId: input.referredUserId, beneficiaryType: "referred", amount: Math.trunc(refereeCredits), metadata: { orderId: input.orderId } }));
      }
    } else if (rule.reward_type === "cash" && Number(rule.commission_pct) > 0) {
      const amount = Math.round(((input.revenue * Number(rule.commission_pct)) / 100) * 100) / 100;
      if (amount > 0) {
        const reward = await store.insertRow("referral_rewards", {
          org_id: referrerOrgId,
          conversion_id: conversionId,
          rule_id: rule.id,
          beneficiary_user_id: referrerUserId,
          beneficiary_type: "referrer",
          reward_type: "cash",
          amount: Math.round(amount),
          status: "pending_payout",
          ledger_id: null,
          metadata: { orderId: input.orderId, revenue: input.revenue, commissionPct: rule.commission_pct },
        });
        await store.insertRow("referral_reward_events", { org_id: referrerOrgId, reward_id: reward.id, event_type: "created", metadata: { amount, currency: input.currency ?? "INR" } });
        rewards.push(reward);
      }
    }
  }
  await store.writeAudit({
    org_id: input.referredOrgId,
    actor_user_id: input.referredUserId,
    action: "referral.converted",
    resource_type: "referral_conversion",
    resource_id: conversionId,
    metadata: { orderId: input.orderId, revenue: input.revenue, rewards: rewards.length },
  });
  return { conversionId, status: "approved", risk, rewards };
}

export async function approveHeldConversion(input: { conversionId: string; actorUserId: string | null }): Promise<{ conversionId: string; status: string }> {
  await ensureExtensionSeed();
  const store = getStore();
  const conversion = await store.getOne<Record<string, unknown>>("referral_conversions", { id: input.conversionId });
  if (!conversion) throw new AppError("NOT_FOUND", "Conversion not found.", 404);
  if (conversion.status !== "held") throw new AppError("CONFLICT", "Conversion is not held for review.", 409);
  const meta = (conversion.metadata ?? {}) as Record<string, unknown>;
  const codeRow = await store.getOne<ReferralCodeRow>("referral_codes", { code: String(meta.code ?? "") });
  if (!codeRow) throw new AppError("NOT_FOUND", "Referral code not found.", 404);
  const program = (await store.getOne<ReferralProgramRow>("referral_programs", { id: codeRow.program_id ?? LOCAL_REFERRAL_PROGRAM })) ?? (await getDefaultProgram());
  const rules = await store.list<ReferralRuleRow>("referral_rules", { program_id: program.id, active: true }, { orderBy: "amount", ascending: false });
  await store.updateRows("referral_conversions", { id: input.conversionId }, { status: "approved" });
  await store.updateRows("referral_risk_assessments", { conversion_id: input.conversionId }, { outcome: "approved", metadata: { approvedBy: input.actorUserId } });
  for (const rule of rules) {
    if (rule.reward_type === "credits" && Number(rule.amount) > 0) {
      await createReward({
        orgId: codeRow.org_id,
        conversionId: input.conversionId,
        rule,
        beneficiaryUserId: codeRow.user_id ?? null,
        beneficiaryType: "referrer",
        amount: Math.trunc(Number(rule.amount)),
        metadata: { orderId: String(conversion.order_id ?? ""), approvedBy: input.actorUserId },
      });
    }
  }
  await store.writeAudit({
    org_id: codeRow.org_id,
    actor_user_id: input.actorUserId,
    action: "referral.conversion_approved",
    resource_type: "referral_conversion",
    resource_id: input.conversionId,
    metadata: { approvedBy: input.actorUserId },
  });
  return { conversionId: input.conversionId, status: "approved" };
}

export async function rejectHeldConversion(input: { conversionId: string; reason: string; actorUserId: string | null }): Promise<void> {
  await ensureExtensionSeed();
  const store = getStore();
  const conversion = await store.getOne<Record<string, unknown>>("referral_conversions", { id: input.conversionId });
  if (!conversion) throw new AppError("NOT_FOUND", "Conversion not found.", 404);
  await store.updateRows("referral_conversions", { id: input.conversionId }, { status: "rejected" });
  await store.updateRows("referral_risk_assessments", { conversion_id: input.conversionId }, { outcome: "rejected", metadata: { reason: input.reason, rejectedBy: input.actorUserId } });
  await store.writeAudit({
    org_id: String(conversion.org_id),
    actor_user_id: input.actorUserId,
    action: "referral.conversion_rejected",
    resource_type: "referral_conversion",
    resource_id: input.conversionId,
    metadata: { reason: input.reason },
  });
}

export interface ReferralDashboard {
  code: ReferralCodeRow;
  clicks: number;
  conversions: number;
  pendingConversions: number;
  totalRewardCredits: number;
  rewards: Array<Record<string, unknown>>;
  recentConversions: Array<Record<string, unknown>>;
}

export async function getReferralDashboard(orgId: string, userId: string | null): Promise<ReferralDashboard> {
  const code = await ensureReferralCode(orgId, userId);
  const store = getStore();
  const [clicks, conversions, rewards] = await Promise.all([
    store.list("referral_click_events", { code: code.code }, { limit: 1000 }),
    store.list<Record<string, unknown>>("referral_conversions", { referrer_user_id: userId ?? "" }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("referral_rewards", { beneficiary_user_id: userId ?? "" }, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  // Conversions live in the referred workspace's org scope; only include
  // conversions whose attribution belongs to a code owned by this org, and
  // project minimal status fields to the dashboard.
  const orgCodes = await store.list<ReferralCodeRow>("referral_codes", { org_id: orgId });
  const orgCodeSet = new Set(orgCodes.map((row) => row.code));
  const attributionLists = await Promise.all(
    [...orgCodeSet].map((code) => store.list<Record<string, unknown>>("referral_attributions", { code }, { orderBy: "created_at", ascending: false, limit: 200 })),
  );
  const attributions = attributionLists.flat();
  const attributionIds = Array.from(new Set(attributions.map((row) => String(row.id)).filter(Boolean)));
  const conversionLists = await Promise.all(
    attributionIds.map((attributionId) => store.list<Record<string, unknown>>("referral_conversions", { attribution_id: attributionId }, { orderBy: "created_at", ascending: false, limit: 50 })),
  );
  const attributedConversions = conversionLists.flat();
  const merged = [...attributedConversions, ...conversions.filter((row) => !attributedConversions.some((c) => c.id === row.id) && row.referrer_user_id === userId)];
  const orgRewards = await store.list<Record<string, unknown>>("referral_rewards", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 });
  const allRewards = [...rewards, ...orgRewards.filter((row) => !rewards.some((r) => r.id === row.id))];
  const recentConversions = merged.slice(0, 25).map((row) => ({
    id: row.id ?? null,
    status: row.status ?? "pending",
    revenue: Number(row.revenue ?? 0),
    currency: row.currency ?? "INR",
    createdAt: row.created_at ?? null,
  }));
  return {
    code,
    clicks: clicks.length,
    conversions: merged.filter((row) => row.status === "approved").length,
    pendingConversions: merged.filter((row) => row.status === "pending" || row.status === "held").length,
    totalRewardCredits: allRewards.filter((row) => row.reward_type === "credits" && row.status === "paid").reduce((sum, row) => sum + Number(row.amount ?? 0), 0),
    rewards: allRewards,
    recentConversions,
  };
}

export async function listReferralFraudQueue(): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const store = getStore();
  const conversions = await store.list<Record<string, unknown>>("referral_conversions", { status: "held" }, { orderBy: "created_at", ascending: false, limit: 100 });
  const assessments = await store.list<Record<string, unknown>>("referral_risk_assessments", {}, { orderBy: "created_at", ascending: false, limit: 200 });
  return conversions.map((conversion) => ({ ...conversion, assessment: assessments.find((a) => a.conversion_id === conversion.id) ?? null }));
}

export async function reverseReferralReward(input: { rewardId: string; reason: string; actorUserId: string | null }): Promise<void> {
  await ensureExtensionSeed();
  const store = getStore();
  const reward = await store.getOne<Record<string, unknown>>("referral_rewards", { id: input.rewardId });
  if (!reward) throw new AppError("NOT_FOUND", "Reward not found.", 404);
  if (reward.status === "reversed") throw new AppError("CONFLICT", "Reward is already reversed.", 409);
  if (typeof reward.ledger_id === "string" && reward.ledger_id) {
    await reverseLedgerEntry({ orgId: String(reward.org_id), ledgerId: reward.ledger_id, reason: input.reason, createdBy: input.actorUserId });
  }
  await store.updateRows("referral_rewards", { id: input.rewardId }, { status: "reversed", metadata: { ...((reward.metadata as Record<string, unknown> | undefined) ?? {}), reversalReason: input.reason } });
  await store.insertRow("referral_reward_events", { org_id: String(reward.org_id), reward_id: input.rewardId, event_type: "reversed", metadata: { reason: input.reason, actorUserId: input.actorUserId } });
  await store.writeAudit({
    org_id: String(reward.org_id),
    actor_user_id: input.actorUserId,
    action: "referral.reward_reversed",
    resource_type: "referral_reward",
    resource_id: input.rewardId,
    metadata: { reason: input.reason },
  });
}

export async function openReferralDispute(input: { orgId: string; conversionId: string; openedBy: string | null; reason: string }): Promise<{ disputeId: string }> {
  await ensureExtensionSeed();
  if (!input.reason.trim()) throw new AppError("VALIDATION_ERROR", "Describe the referral dispute.", 400);
  const store = getStore();
  const conversion = await store.getOne<Record<string, unknown>>("referral_conversions", { id: input.conversionId });
  if (!conversion) throw new AppError("NOT_FOUND", "Referral conversion not found.", 404);
  const ownsReferred = String(conversion.referred_org_id ?? "") === input.orgId || String(conversion.org_id ?? "") === input.orgId;
  let ownsReferrer = false;
  if (!ownsReferred) {
    const metadata = (conversion.metadata && typeof conversion.metadata === "object" ? conversion.metadata : {}) as Record<string, unknown>;
    let referralCode = typeof metadata.code === "string" && metadata.code.trim() ? metadata.code.trim() : null;
    if (!referralCode && conversion.attribution_id) {
      const attribution = await store.getOne<Record<string, unknown>>("referral_attributions", { id: String(conversion.attribution_id) });
      if (attribution && typeof attribution.code === "string" && attribution.code.trim()) {
        referralCode = attribution.code.trim();
      }
    }
    if (referralCode) {
      const codeRow = await store.getOne<ReferralCodeRow>("referral_codes", { code: referralCode });
      ownsReferrer = Boolean(codeRow && String(codeRow.org_id) === input.orgId);
    }
  }
  if (!ownsReferred && !ownsReferrer) {
    throw new AppError("NOT_FOUND", "Referral conversion not found.", 404);
  }
  const row = await store.insertRow("referral_disputes", {
    org_id: input.orgId,
    conversion_id: input.conversionId,
    opened_by: input.openedBy,
    reason: input.reason.trim(),
    status: "open",
  });
  return { disputeId: String(row.id) };
}

export async function resolveReferralDispute(input: { disputeId: string; resolution: string; status: "resolved" | "rejected"; actorUserId: string | null }): Promise<void> {
  await ensureExtensionSeed();
  const store = getStore();
  const dispute = await store.getOne<Record<string, unknown>>("referral_disputes", { id: input.disputeId });
  if (!dispute) throw new AppError("NOT_FOUND", "Dispute not found.", 404);
  await store.updateRows("referral_disputes", { id: input.disputeId }, { status: input.status, resolution: input.resolution, resolved_by: input.actorUserId });
  await store.writeAudit({
    org_id: String(dispute.org_id),
    actor_user_id: input.actorUserId,
    action: "referral.dispute_resolved",
    resource_type: "referral_dispute",
    resource_id: input.disputeId,
    metadata: { status: input.status, resolution: input.resolution },
  });
}

export async function listReferralDisputes(): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>("referral_disputes", {}, { orderBy: "created_at", ascending: false, limit: 100 });
}

export async function listReferralAttributionsForOrg(orgId: string): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>("referral_attributions", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 50 });
}
