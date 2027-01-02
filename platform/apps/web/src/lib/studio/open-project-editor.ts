export const GATE2_LAUNCH_ENDPOINT = "/api/studio/gate2/launch";

export type OpenProjectResult = "gate2" | "fallback";

export type EditorSettingsSection =
  | "models"
  | "users"
  | "account"
  | "appearance"
  | "channels"
  | "memory"
  | "subagents"
  | "notification"
  | "about";

export async function openProjectWithGate2Fallback(
  projectId: string,
  fallbackNavigate: (path: string) => void,
  options?: {
    fetchImpl?: typeof fetch;
    redirectImpl?: (url: string) => void;
    settingsSection?: EditorSettingsSection;
  },
): Promise<OpenProjectResult> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const redirectImpl = options?.redirectImpl ?? ((url: string) => window.location.assign(url));

  try {
    const response = await fetchImpl(GATE2_LAUNCH_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        ...(options?.settingsSection ? { settingsSection: options.settingsSection } : {}),
      }),
    });
    if (response.ok) {
      const json = (await response.json().catch(() => null)) as {
        data?: { editorUrl?: unknown };
      } | null;
      const editorUrl = json?.data?.editorUrl;
      if (typeof editorUrl === "string" && editorUrl.length > 0) {
        redirectImpl(editorUrl);
        return "gate2";
      }
    }
  } catch {
    // Fall back to the built-in Studio editor when Gate 2 launch fails.
  }

  fallbackNavigate(`/studio/${projectId}`);
  return "fallback";
}

