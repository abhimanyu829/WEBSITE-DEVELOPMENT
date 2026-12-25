import { createEditorSession } from "@/features/agent/sessions";
import type { AuthContext } from "@getlayers/shared";

export async function createAgentSessionForTest(auth: AuthContext, projectId: string) {
  return createEditorSession({ auth, projectId });
}
