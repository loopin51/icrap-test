import { requireActiveUser } from "@/lib/admin/guard";
import { listJobNamespaces } from "@/lib/jobs/namespaces";
import { listJobs } from "@/lib/jobs/list";
import { DEFAULT_MAX_RUNTIME_HOURS } from "@/lib/jobs/validate";
import { gateFail, handleSubmit, json, jobsClients, k8sFailure, notConfigured } from "@/lib/jobs/http";

export async function GET() {
  const gate = await requireActiveUser();
  if (!gate.ok) return gateFail(gate);
  const clients = jobsClients();
  if (!clients) return notConfigured();
  try {
    // 팀을 옮긴 사람·강등된 관리자의 예전 잡도 보이도록 본인 팀이 아니라 모든 잡 ns(팀·관리자)를 소유자 라벨로 본다.
    // 잡 토큰(writer)으로 읽는다 — portal-reader 가 먼저 만료돼도 목록이 죽으면 안 된다(F2).
    const namespaces = await listJobNamespaces(clients.writer);
    return json(await listJobs(clients.writer, namespaces, gate.userId));
  } catch (e) {
    return k8sFailure(e, "api/jobs");
  }
}

export async function POST(req: Request) {
  const gate = await requireActiveUser();
  if (!gate.ok) return gateFail(gate);
  const body = await req.json().catch(() => null);
  // 연구원 잡의 우선순위와 최대 실행 시간은 플랫폼이 정한다(spec §2.8). 본문 값을 읽지 않는다.
  return handleSubmit(gate, body, { priority: "low", maxRuntimeHours: DEFAULT_MAX_RUNTIME_HOURS });
}
