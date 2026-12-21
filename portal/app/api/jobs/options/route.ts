import { requireActiveUser } from "@/lib/admin/guard";
import { tokenDaysRemaining } from "@/lib/k8s/token-expiry";
import { getTeam } from "@/lib/jobs/teams";
import { jobNamespaceFor } from "@/lib/jobs/job-namespace";
import { JOB_IMAGES, DEFAULT_IMAGE_ID } from "@/lib/jobs/images";
import { NODES_PATH, summarizeGpuClasses } from "@/lib/jobs/gpu-classes";
import { gateFail, json, jobsClients, notConfigured } from "@/lib/jobs/http";
import { upstreamFailure } from "@/lib/http-errors";
import type { GpuClassInfo, JobOptions } from "@/lib/jobs/types";

export async function GET() {
  const gate = await requireActiveUser();
  if (!gate.ok) return gateFail(gate);
  const clients = jobsClients();
  if (!clients) return notConfigured();

  let team: string | null;
  try {
    team = await getTeam(gate.userId);
  } catch (e) {
    return upstreamFailure("api/jobs/options", e, { error: "team_lookup_failed", status: 500, detail: "팀 정보를 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.", headers: { "Cache-Control": "no-store" } });
  }

  // 노드를 못 읽으면 null 로 둔다. 0 이나 빈 배열로 두면 "GPU 노드가 없다" 로 읽힌다.
  let gpuClasses: GpuClassInfo[] | null = null;
  if (clients.reader) {
    try {
      gpuClasses = summarizeGpuClasses(await clients.reader.getJson<unknown>(NODES_PATH));
    } catch {
      gpuClasses = null;
    }
  }

  // 팀이 없는 관리자는 관리자 큐를 받는다(제출 판정과 같은 함수).
  const target = jobNamespaceFor(team, gate.profile.role === "admin");
  const out: JobOptions = {
    team: target?.namespace ?? null,
    queue: target?.queue ?? null,
    images: JOB_IMAGES,
    defaultImageId: DEFAULT_IMAGE_ID,
    gpuClasses,
    cordonedGpuNodes: gpuClasses ? gpuClasses.reduce((n, c) => n + c.cordonedNodes, 0) : null,
    // 토큰 값은 싣지 않는다 — 남은 일수만.
    tokenDaysRemaining: tokenDaysRemaining(clients.jobsToken),
  };
  return json(out);
}
