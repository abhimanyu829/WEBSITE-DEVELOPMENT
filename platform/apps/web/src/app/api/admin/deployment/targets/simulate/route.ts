import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { simulateDeploymentTarget } from "@/features/production-upgrade/targets";
import { isLoadBalancingAlgorithm, type LoadBalancingAlgorithm } from "@getlayers/load-balancer";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requirePlatformAdmin();
    await requireAdminTotpSession();
    const url = new URL(request.url);
    const plan = url.searchParams.get("plan");
    const orgId = url.searchParams.get("orgId");
    const memoryRaw = url.searchParams.get("memoryMb");
    const cpuRaw = url.searchParams.get("cpuCores");
    const size = url.searchParams.get("size");
    const algorithmRaw = url.searchParams.get("algorithm");
    const affinityKey = url.searchParams.get("affinityKey");
    const previousServerId = url.searchParams.get("previousServerId");
    const memoryMb = memoryRaw !== null && memoryRaw !== "" ? Number(memoryRaw) : undefined;
    const cpuCores = cpuRaw !== null && cpuRaw !== "" ? Number(cpuRaw) : undefined;
    const algorithm: LoadBalancingAlgorithm | undefined = isLoadBalancingAlgorithm(algorithmRaw) ? algorithmRaw : undefined;
    const result = await simulateDeploymentTarget({
      ...(plan ? { plan } : {}),
      ...(orgId ? { orgId } : {}),
      ...(memoryMb !== undefined && Number.isFinite(memoryMb) ? { memoryMb } : {}),
      ...(cpuCores !== undefined && Number.isFinite(cpuCores) ? { cpuCores } : {}),
      ...(size ? { size } : {}),
      ...(algorithm ? { algorithm } : {}),
      ...(affinityKey ? { affinityKey } : {}),
      ...(previousServerId ? { previousServerId } : {}),
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
