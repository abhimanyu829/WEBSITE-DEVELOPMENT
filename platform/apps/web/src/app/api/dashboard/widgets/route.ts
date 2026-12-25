import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { getDashboardWidgetPreferences, saveDashboardWidgetPreferences } from "@/features/dashboard/dashboard";

export const dynamic = "force-dynamic";

const schema = z.object({
  widgets: z.array(
    z.object({
      widgetId: z.string().trim().min(1).max(40),
      position: z.number().int().min(0).max(100),
      visible: z.boolean(),
      size: z.enum(["sm", "md", "lg"]).optional(),
    }),
  ).min(1).max(30),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    return jsonOk({ widgets: await getDashboardWidgetPreferences(auth.orgId, auth.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const widgets = await saveDashboardWidgetPreferences({
      orgId: auth.orgId,
      userId: auth.userId,
      widgets: input.widgets.map((widget) => ({
        widgetId: widget.widgetId,
        position: widget.position,
        visible: widget.visible,
        ...(widget.size !== undefined ? { size: widget.size } : {}),
      })),
    });
    return jsonOk({ widgets });
  } catch (error) {
    return handleApiError(error);
  }
}
