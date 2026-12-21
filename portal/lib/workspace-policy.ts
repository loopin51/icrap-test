import { getPool } from "@/lib/db";
import { jobsClusterConfig, makeK8sClient } from "@/lib/k8s/client";
import { syncManagedConfigMap, type Roster, type RosterClient, type RosterSyncResult } from "@/lib/jobs/team-roster";

// 워크스페이스 개수 제한의 면제 명부 — 템플릿이 읽는다(coder-templates/*/main.tf 의 "워크스페이스 개수 제한").
// 포털은 생성 라우트에서 개수를 먼저 막지만, 연구원은 Coder 웹 UI 에서 직접 만들 수도 있어 템플릿이 다시 막는다.
// 템플릿은 포털 DB 를 못 읽으므로 "누가 관리자인가" 를 이 ConfigMap 에 `<Coder 사용자 id> = unlimited` 로 쓴다.
// ConfigMap 과 권한(이 이름에 get/patch)은 terraform/modules/portal-jobs 가 만든다.
// ⚠️ 명부가 비어 있거나 늦게 맞춰지면 관리자도 템플릿에서 2개에 막힌다(닫힌 쪽으로 넘어진다).
// 그래서 생성 라우트가 만들기 직전에 맞춘다.
export const POLICY_PATH = "/api/v1/namespaces/workloads/configmaps/lab-workspace-policy";
export const UNLIMITED = "unlimited";

export async function loadDesiredPolicy(): Promise<Roster> {
  const { rows } = await getPool().query(
    `select ci.coder_user_id
       from platform.profiles p
       join platform.coder_identity ci on ci.user_id = p.user_id
      where p.role = 'admin' and ci.coder_user_id is not null`,
  );
  const out: Roster = {};
  for (const r of rows as { coder_user_id: string }[]) out[String(r.coder_user_id)] = UNLIMITED;
  return out;
}

export async function syncWorkspacePolicy(client: RosterClient, desired: Roster): Promise<{ changed: number }> {
  return syncManagedConfigMap(client, POLICY_PATH, desired);
}

// 던지지 않는다 — 명부 갱신 실패로 생성·권한 변경이 막히면 안 된다. 다음 동기화에서 바로잡힌다.
export async function syncWorkspacePolicyQuietly(): Promise<RosterSyncResult> {
  const cfg = jobsClusterConfig();
  if (!cfg) return { ok: false, reason: "jobs_token_missing" };
  try {
    return { ok: true, ...(await syncWorkspacePolicy(makeK8sClient(cfg), await loadDesiredPolicy())) };
  } catch (e) {
    console.error("[workspace-policy] 동기화 실패:", (e as Error).message);
    return { ok: false, reason: (e as Error).message };
  }
}
