"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save, Check } from "lucide-react";
import type { FeatureKey } from "@getlayers/shared";
import { apiRequest } from "@/lib/api-client";
import type { ManagedBillingOption, ManagedPlanDefinition } from "@/features/plans/catalog";

type DraftState = {
  name: string;
  eyebrow: string;
  description: string;
  cadenceLabel: string;
  highlight: boolean;
  featuresText: string;
  billingOptions: ManagedBillingOption[];
  limits: Record<FeatureKey, number>;
  reason: string;
};

function toDraft(plan: ManagedPlanDefinition): DraftState {
  return {
    name: plan.name,
    eyebrow: plan.eyebrow,
    description: plan.description,
    cadenceLabel: plan.cadenceLabel,
    highlight: plan.highlight,
    featuresText: plan.features.join("\n"),
    billingOptions: plan.billingOptions.map((option) => ({ ...option })),
    limits: { ...plan.limits },
    reason: "",
  };
}

export function AdminPlanCatalogEditor({ initialPlans }: { initialPlans: ManagedPlanDefinition[] }) {
  const router = useRouter();
  const [drafts, setDrafts] = useState<Record<string, DraftState>>(() =>
    Object.fromEntries(initialPlans.map((plan) => [plan.id, toDraft(plan)])),
  );
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function updateDraft(planId: string, updater: (prev: DraftState) => DraftState) {
    setDrafts((prev) => {
      const current = prev[planId];
      if (!current) return prev;
      return { ...prev, [planId]: updater(current) };
    });
  }

  function updateOption(planId: string, index: number, patch: Partial<ManagedBillingOption>) {
    updateDraft(planId, (prev) => ({
      ...prev,
      billingOptions: prev.billingOptions.map((option, idx) => (idx === index ? { ...option, ...patch } : option)),
    }));
  }

  async function savePlan(plan: ManagedPlanDefinition) {
    const draft = drafts[plan.id];
    if (!draft) return;
    setSavingId(plan.id);
    setSavedId(null);
    setError(null);
    setNotice(null);

    const features = draft.featuresText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    const primaryAmount =
      plan.id === "free"
        ? 0
        : Number((draft.billingOptions.find((option) => option.id === "monthly") ?? draft.billingOptions[0])?.amountInr ?? 0);

    const result = await apiRequest<{ plan: ManagedPlanDefinition }>("/api/admin/plans/catalog", {
      method: "PUT",
      body: {
        planId: plan.id,
        name: draft.name.trim(),
        eyebrow: draft.eyebrow.trim(),
        description: draft.description.trim(),
        cadenceLabel: draft.cadenceLabel.trim(),
        highlight: draft.highlight,
        amountInr: primaryAmount,
        billingOptions: draft.billingOptions.map((option) => ({
          id: option.id,
          label: option.label.trim(),
          amountInr: Number(option.amountInr),
          interval: option.interval,
          note: option.note.trim(),
          ...(option.razorpayPlanId?.trim() ? { razorpayPlanId: option.razorpayPlanId.trim() } : { razorpayPlanId: null }),
        })),
        features,
        limits: draft.limits,
        reason: draft.reason.trim(),
      },
    });

    if (!result.ok) {
      setError(result.error ?? `Could not save ${plan.name} plan.`);
      setSavingId(null);
      return;
    }

    if (result.data?.plan) {
      setDrafts((prev) => ({ ...prev, [plan.id]: toDraft(result.data!.plan) }));
    }
    setSavingId(null);
    setSavedId(plan.id);
    setNotice(`${draft.name} updated. Live /pricing and billing checkout now use this price and feature list.`);
    router.refresh();
  }

  return (
    <section className="glass-card" style={{ display: "grid", gap: 18 }}>
      <div>
        <h3>Pricing page & checkout catalog</h3>
        <p>Edit plan prices (INR), billing options, and feature bullets displayed on /pricing. Checkout uses these exact live prices.</p>
      </div>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div style={{ display: "grid", gap: 16 }}>
        {initialPlans.map((plan) => {
          const draft = drafts[plan.id];
          if (!draft) return null;
          const isSaving = savingId === plan.id;
          const isSaved = savedId === plan.id;
          return (
            <div
              key={plan.id}
              style={{
                border: "1px solid var(--line-soft, rgba(255,255,255,0.12))",
                borderRadius: 12,
                padding: 16,
                display: "grid",
                gap: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <strong style={{ fontSize: 16 }}>{draft.name}</strong>
                  <span className="mono badge">{plan.id}</span>
                  {plan.managed && <span className="badge success">Live DB v{plan.version ?? 1}</span>}
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                  <input
                    type="checkbox"
                    checked={draft.highlight}
                    onChange={(event) => updateDraft(plan.id, (prev) => ({ ...prev, highlight: event.target.checked }))}
                  />
                  Highlight (“Most popular”)
                </label>
              </div>

              <div className="form-row">
                <div className="field">
                  <label htmlFor={`cat-name-${plan.id}`}>Plan name</label>
                  <input
                    id={`cat-name-${plan.id}`}
                    className="input"
                    value={draft.name}
                    onChange={(event) => updateDraft(plan.id, (prev) => ({ ...prev, name: event.target.value }))}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`cat-eyebrow-${plan.id}`}>Eyebrow</label>
                  <input
                    id={`cat-eyebrow-${plan.id}`}
                    className="input"
                    value={draft.eyebrow}
                    onChange={(event) => updateDraft(plan.id, (prev) => ({ ...prev, eyebrow: event.target.value }))}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`cat-cadence-${plan.id}`}>Cadence label</label>
                  <input
                    id={`cat-cadence-${plan.id}`}
                    className="input"
                    value={draft.cadenceLabel}
                    onChange={(event) => updateDraft(plan.id, (prev) => ({ ...prev, cadenceLabel: event.target.value }))}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor={`cat-desc-${plan.id}`}>Description</label>
                <input
                  id={`cat-desc-${plan.id}`}
                  className="input"
                  value={draft.description}
                  onChange={(event) => updateDraft(plan.id, (prev) => ({ ...prev, description: event.target.value }))}
                />
              </div>

              {draft.billingOptions.length > 0 && (
                <div style={{ display: "grid", gap: 8 }}>
                  <label style={{ fontSize: 12, opacity: 0.85 }}>Billing options (used for /pricing & Razorpay checkout)</label>
                  {draft.billingOptions.map((option, index) => (
                    <div key={option.id} className="form-row" style={{ alignItems: "end" }}>
                      <div className="field">
                        <label htmlFor={`cat-opt-label-${plan.id}-${option.id}`}>{option.id} label</label>
                        <input
                          id={`cat-opt-label-${plan.id}-${option.id}`}
                          className="input"
                          value={option.label}
                          onChange={(event) => updateOption(plan.id, index, { label: event.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`cat-opt-price-${plan.id}-${option.id}`}>Price (INR)</label>
                        <input
                          id={`cat-opt-price-${plan.id}-${option.id}`}
                          className="input"
                          type="number"
                          min={0}
                          step="1"
                          value={option.amountInr}
                          onChange={(event) => updateOption(plan.id, index, { amountInr: Number(event.target.value) })}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`cat-opt-note-${plan.id}-${option.id}`}>Checkout note</label>
                        <input
                          id={`cat-opt-note-${plan.id}-${option.id}`}
                          className="input"
                          value={option.note}
                          onChange={(event) => updateOption(plan.id, index, { note: event.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`cat-opt-rzp-${plan.id}-${option.id}`}>Razorpay plan ID (optional)</label>
                        <input
                          id={`cat-opt-rzp-${plan.id}-${option.id}`}
                          className="input mono"
                          placeholder="Auto order if blank/changed"
                          value={option.razorpayPlanId ?? ""}
                          onChange={(event) => updateOption(plan.id, index, { razorpayPlanId: event.target.value })}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="field">
                <label htmlFor={`cat-features-${plan.id}`}>Feature bullets (one per line)</label>
                <textarea
                  id={`cat-features-${plan.id}`}
                  className="textarea"
                  rows={6}
                  value={draft.featuresText}
                  onChange={(event) => updateDraft(plan.id, (prev) => ({ ...prev, featuresText: event.target.value }))}
                />
              </div>

              <div className="form-row">
                <div className="field">
                  <label htmlFor={`cat-lim-proj-${plan.id}`}>Project limit</label>
                  <input
                    id={`cat-lim-proj-${plan.id}`}
                    className="input"
                    type="number"
                    value={draft.limits.project_limit}
                    onChange={(event) =>
                      updateDraft(plan.id, (prev) => ({
                        ...prev,
                        limits: { ...prev.limits, project_limit: Number(event.target.value) },
                      }))
                    }
                  />
                </div>
                <div className="field">
                  <label htmlFor={`cat-lim-edits-${plan.id}`}>AI edits / mo</label>
                  <input
                    id={`cat-lim-edits-${plan.id}`}
                    className="input"
                    type="number"
                    value={draft.limits.ai_edits}
                    onChange={(event) =>
                      updateDraft(plan.id, (prev) => ({
                        ...prev,
                        limits: { ...prev.limits, ai_edits: Number(event.target.value) },
                      }))
                    }
                  />
                </div>
                <div className="field">
                  <label htmlFor={`cat-lim-dep-${plan.id}`}>Deployments / mo</label>
                  <input
                    id={`cat-lim-dep-${plan.id}`}
                    className="input"
                    type="number"
                    value={draft.limits.deployments}
                    onChange={(event) =>
                      updateDraft(plan.id, (prev) => ({
                        ...prev,
                        limits: { ...prev.limits, deployments: Number(event.target.value) },
                      }))
                    }
                  />
                </div>
                <div className="field">
                  <label htmlFor={`cat-lim-dom-${plan.id}`}>Custom domains</label>
                  <input
                    id={`cat-lim-dom-${plan.id}`}
                    className="input"
                    type="number"
                    value={draft.limits.custom_domains}
                    onChange={(event) =>
                      updateDraft(plan.id, (prev) => ({
                        ...prev,
                        limits: { ...prev.limits, custom_domains: Number(event.target.value) },
                      }))
                    }
                  />
                </div>
              </div>

              <div className="form-row" style={{ alignItems: "end" }}>
                <div className="field" style={{ flex: 1 }}>
                  <label htmlFor={`cat-reason-${plan.id}`}>Audit reason (min 4 chars)</label>
                  <input
                    id={`cat-reason-${plan.id}`}
                    className="input"
                    placeholder={`e.g. Updated ${draft.name} price and feature copy`}
                    value={draft.reason}
                    onChange={(event) => updateDraft(plan.id, (prev) => ({ ...prev, reason: event.target.value }))}
                  />
                </div>
                <div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={isSaving || draft.reason.trim().length < 4}
                    onClick={() => savePlan(plan)}
                  >
                    {isSaving ? <Loader2 size={14} className="spin" /> : isSaved ? <Check size={14} /> : <Save size={14} />}
                    {isSaving ? "Saving…" : isSaved ? "Saved" : `Save ${draft.name}`}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

