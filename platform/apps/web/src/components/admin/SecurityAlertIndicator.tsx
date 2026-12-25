"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BellRing, Volume2, VolumeX } from "lucide-react";
import { apiRequest } from "@/lib/api-client";

interface AlertSummary {
  criticalOpen: number;
  openIncidents: number;
  unacknowledgedAlerts: number;
  latestIncident: { id: string; incidentNumber: string; title: string; severity: string } | null;
}

const SOUND_PREF_KEY = "abhihideveloper-security-alert-sound";

export function SecurityAlertIndicator() {
  const [summary, setSummary] = useState<AlertSummary | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const lastCritical = useRef(0);
  const lastBeepAt = useRef(0);

  useEffect(() => {
    setSoundEnabled(window.localStorage.getItem(SOUND_PREF_KEY) === "on");
  }, []);

  const load = useCallback(async () => {
    const result = await apiRequest<AlertSummary>("/api/admin/security/red-alert-summary");
    if (!result.ok || !result.data) return;
    setSummary(result.data);
    const critical = result.data.criticalOpen;
    const now = Date.now();
    if (soundEnabled && critical > lastCritical.current && now - lastBeepAt.current > 20_000) {
      lastBeepAt.current = now;
      try {
        const AudioContextCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioContextCtor) {
          const ctx = new AudioContextCtor();
          const oscillator = ctx.createOscillator();
          const gain = ctx.createGain();
          oscillator.type = "square";
          oscillator.frequency.value = 880;
          gain.gain.value = 0.04;
          oscillator.connect(gain).connect(ctx.destination);
          oscillator.start();
          oscillator.stop(ctx.currentTime + 0.35);
        }
      } catch {
        // Browser audio requires a prior user gesture; the visual red indicator remains authoritative.
      }
    }
    lastCritical.current = critical;
  }, [soundEnabled]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(timer);
  }, [load]);

  function toggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    window.localStorage.setItem(SOUND_PREF_KEY, next ? "on" : "off");
  }

  if (!summary || (summary.criticalOpen === 0 && summary.unacknowledgedAlerts === 0 && summary.openIncidents === 0)) return null;
  const critical = summary.criticalOpen > 0;
  return (
    <div
      role={critical ? "alert" : "status"}
      aria-live={critical ? "assertive" : "polite"}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        flexWrap: "wrap",
        padding: "10px 16px",
        marginBottom: 16,
        borderRadius: 12,
        border: `1px solid ${critical ? "rgba(239,68,68,.75)" : "rgba(245,158,11,.6)"}`,
        background: critical ? "rgba(127,29,29,.35)" : "rgba(120,53,15,.25)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
        <BellRing size={16} color={critical ? "#ef4444" : "#f59e0b"} />
        <strong style={{ fontSize: 12.5 }}>
          {critical ? "CRITICAL SECURITY ALERT" : "Security attention required"}
        </strong>
        <span style={{ fontSize: 12 }} className="muted">
          {summary.criticalOpen} critical incident(s), {summary.openIncidents} open, {summary.unacknowledgedAlerts} unacknowledged alert(s)
          {summary.latestIncident ? ` — latest ${summary.latestIncident.incidentNumber}: ${summary.latestIncident.title}` : ""}
        </span>
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button type="button" className="btn btn-ghost btn-sm" onClick={toggleSound} title="Toggle audible alert sound for new critical incidents">
          {soundEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />} Alert sound {soundEnabled ? "on" : "off"}
        </button>
        <Link href={summary.latestIncident ? `/admin/security/incidents/${summary.latestIncident.id}` : "/admin/security/incidents"} className="btn btn-danger btn-sm">
          Open incident
        </Link>
      </div>
    </div>
  );
}
