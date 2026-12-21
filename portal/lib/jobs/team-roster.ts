import { getPool } from "@/lib/db";
import { jobsClusterConfig, makeK8sClient } from "@/lib/k8s/client";
import { ADMIN_JOB_NAMESPACE } from "./job-namespace";

// `<Coder 사용자 id> = <팀 ns>` 를 쓴다. ConfigMap 과 권한(이 이름 하나에 get/patch)은
// terraform/modules/portal-jobs 가 만든다 — 포털은 만들거나 지우지 못한다.
// 팀이 없는 관리자는 관리자 ns(`admin`)로 쓴다 — 템플릿이 `shared-admin` 을 /shared 로 붙인다(2026-10-17).
export const ROSTER_PATH = "/api/v1/namespaces/workloads/configmaps/lab-team-membership";

export type Roster = Record<string, string>;

export interface RosterClient {
  getJson<T>(path: string): Promise<T>;
  patchJson<T>(path: string, body: unknown): Promise<T>;
}

// Coder 계정이 아직 없는 사람(포털에 한 번도 안 들어온 초대자)은 빠진다. 그 사람이 워크스페이스를
// 만들 때 생성 경로가 다시 동기화하므로 그때 들어간다.
// 팀이 있으면 팀(관리자여도), 팀이 없는 관리자는 관리자 ns 다 — lib/jobs/job-namespace.ts 의 jobNamespaceFor 와 같은 판정.
export async function loadDesiredRoster(): Promise<Roster> {
  const { rows } = await getPool().query(
    `select ci.coder_user_id, coalesce(tm.team, $1) as team
       from platform.coder_identity ci
       left join platform.team_membership tm on tm.user_id = ci.user_id
       left join platform.profiles p on p.user_id = ci.user_id
      where ci.coder_user_id is not null
        and (tm.team is not null or p.role = 'admin')`,
    [ADMIN_JOB_NAMESPACE],
  );
  const out: Roster = {};
  for (const r of rows as { coder_user_id: string; team: string }[]) out[String(r.coder_user_id)] = r.team;
  return out;
}

// 바꿀 키만 담은 merge patch. 명부에서 빠진 사람은 null(= 키 삭제)이다. 바꿀 것이 없으면 null.
export function planRosterPatch(current: Roster, desired: Roster): Record<string, string | null> | null {
  const patch: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(desired)) if (current[k] !== v) patch[k] = v;
  for (const k of Object.keys(current)) if (!(k in desired)) patch[k] = null;
  return Object.keys(patch).length > 0 ? patch : null;
}

// 명부 전체를 DB 에 맞춘다. 키 하나만 고치지 않는 이유: 배정·해제·계정 삭제(on delete cascade)·
// Coder 계정 생성이 서로 다른 경로에서 일어난다. 어느 경로에서 부르든 결과가 같아야 어긋남이 쌓이지 않는다.
export async function syncTeamRoster(client: RosterClient, desired: Roster): Promise<{ changed: number }> {
  return syncManagedConfigMap(client, ROSTER_PATH, desired);
}

// 포털이 내용 전체를 소유하는 ConfigMap 을 DB 에서 만든 목표값에 맞춘다. 워크스페이스 개수 제한의
// 면제 명부(lib/workspace-policy.ts)도 같은 방식이라 공유한다.
export async function syncManagedConfigMap(client: RosterClient, path: string, desired: Roster): Promise<{ changed: number }> {
  const cm = await client.getJson<{ data?: Roster }>(path);
  const patch = planRosterPatch(cm.data ?? {}, desired);
  if (!patch) return { changed: 0 };
  await client.patchJson(path, { data: patch });
  return { changed: Object.keys(patch).length };
}

export type RosterSyncResult = { ok: true; changed: number } | { ok: false; reason: string };

// 라우트·화면용. 던지지 않는다 — 팀 배정과 워크스페이스 생성이 이것 때문에 막히면 안 된다.
// 실패하면 그 사람의 워크스페이스에 /shared 가 안 붙을 뿐이고, 다음 동기화에서 바로잡힌다.
export async function syncTeamRosterQuietly(): Promise<RosterSyncResult> {
  const cfg = jobsClusterConfig();
  if (!cfg) return { ok: false, reason: "jobs_token_missing" };
  try {
    return { ok: true, ...(await syncTeamRoster(makeK8sClient(cfg), await loadDesiredRoster())) };
  } catch (e) {
    console.error("[team-roster] 동기화 실패:", (e as Error).message);
    return { ok: false, reason: (e as Error).message };
  }
}
