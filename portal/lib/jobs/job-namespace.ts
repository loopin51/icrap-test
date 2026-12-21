// 잡이 들어갈 네임스페이스를 정한다(spec 2026-10-17-admin-without-team). 팀이 있으면 관리자여도 팀 큐다 — 관리자 큐는
// 팀이 없는 관리자의 자리다. 관리자 큐는 자기 몫이 0 이라 cohort 의 빈 자원만 빌리고, 팀이 되찾으면 선점된다.
// 클라이언트 컴포넌트도 import 할 수 있도록 다른 모듈을 import 하지 않는다.
export const ADMIN_JOB_NAMESPACE = "admin";

export type JobQueueKind = "team" | "admin";

export function jobNamespaceFor(team: string | null, isAdmin: boolean): { namespace: string; queue: JobQueueKind } | null {
  if (team) return { namespace: team, queue: "team" };
  if (isAdmin) return { namespace: ADMIN_JOB_NAMESPACE, queue: "admin" };
  return null;
}
