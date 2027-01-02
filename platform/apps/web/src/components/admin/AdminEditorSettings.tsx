"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Bell,
  Bot,
  Brain,
  Cable,
  Globe,
  Info,
  Loader2,
  Mail,
  Palette,
  Settings2,
  User,
  UserCog,
  UsersRound,
} from "lucide-react";
import {
  openProjectWithGate2Fallback,
  type EditorSettingsSection,
} from "@/lib/studio/open-project-editor";

interface EditorProjectOption {
  id: string;
  name: string;
  status: string;
}

const SETTINGS_BUTTONS: Array<{
  section: EditorSettingsSection;
  label: string;
  description: string;
  icon: typeof Settings2;
}> = [
  {
    section: "appearance",
    label: "Appearance",
    description: "Theme, layout and editor display preferences.",
    icon: Palette,
  },
  {
    section: "models",
    label: "Models",
    description: "Inspect active models and editor model settings.",
    icon: Bot,
  },
  {
    section: "account",
    label: "Account",
    description: "Account profile and editor session settings.",
    icon: User,
  },
  {
    section: "users",
    label: "Users",
    description: "Editor user management controls (admin only).",
    icon: UserCog,
  },
  {
    section: "notification",
    label: "Notifications",
    description: "In-editor alerts and notification preferences.",
    icon: Bell,
  },
  {
    section: "channels",
    label: "Channels",
    description: "Messaging and external channel connections.",
    icon: Cable,
  },
  {
    section: "memory",
    label: "Memory",
    description: "Persistent context and memory behavior.",
    icon: Brain,
  },
  {
    section: "subagents",
    label: "Subagents",
    description: "Configure subagent delegation defaults.",
    icon: UsersRound,
  },
  {
    section: "about",
    label: "About",
    description: "Version, build and ABHIBHIDEV editor details.",
    icon: Info,
  },
];

export function AdminEditorSettings({ projects }: { projects: EditorProjectOption[] }) {
  const router = useRouter();
  const [selectedProjectId, setSelectedProjectId] = useState(projects[0]?.id ?? "");
  const [busySection, setBusySection] = useState<EditorSettingsSection | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function launchSection(section: EditorSettingsSection) {
    if (!selectedProjectId) {
      setError("Create or select an active project first to open Editor settings.");
      return;
    }
    setError(null);
    setBusySection(section);
    try {
      await openProjectWithGate2Fallback(
        selectedProjectId,
        (path) => router.push(path),
        { settingsSection: section },
      );
    } catch {
      setError("Could not launch Editor settings. Try again.");
    } finally {
      setTimeout(() => setBusySection(null), 1500);
    }
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}

      <section className="glass-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
          <div>
            <h3 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Settings2 size={17} /> Settings &amp; more (ABHIBHIDEV Editor)
            </h3>
            <p style={{ marginTop: 6 }}>
              Relocated from the editor sidebar. Each button opens the exact original ABHIBHIDEV settings panel with full functionality preserved.
            </p>
          </div>
          <div className="field" style={{ minWidth: 260 }}>
            <label htmlFor="editor-settings-project">Target workspace project</label>
            <select
              id="editor-settings-project"
              className="select"
              value={selectedProjectId}
              onChange={(event) => setSelectedProjectId(event.target.value)}
            >
              {projects.length === 0 ? (
                <option value="">No active projects available</option>
              ) : (
                projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name} ({project.status.replace("_", " ")})
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        <div className="three-col" style={{ gap: 12, marginTop: 18 }}>
          {SETTINGS_BUTTONS.map(({ section, label, description, icon: Icon }) => {
            const busy = busySection === section;
            return (
              <button
                key={section}
                type="button"
                className="quick-tile"
                onClick={() => void launchSection(section)}
                disabled={busySection !== null || !selectedProjectId}
                style={{ textAlign: "left", cursor: selectedProjectId ? "pointer" : "not-allowed" }}
              >
                <strong style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {busy ? <Loader2 size={15} className="spin" /> : <Icon size={15} />}
                  {label}
                </strong>
                <span>{description}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 18 }}>
          <a
            href="https://abhibhiwebservices.abhibhideveloper.tech/"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-ghost btn-sm"
          >
            <Globe size={14} /> Official website
          </a>
          <a href="mailto:support@abhibhideveloper.tech" className="btn btn-ghost btn-sm">
            <Mail size={14} /> Contact us
          </a>
        </div>
      </section>
    </div>
  );
}

