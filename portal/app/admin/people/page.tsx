import { requireAdminPage } from "@/lib/admin/guard";
import { listUsers, type AdminUserView } from "@/lib/admin/users";
import { PeopleTable } from "@/components/admin/people-table";
import { adminCoder } from "@/lib/http";
import { reconcileCoderStatus } from "@/lib/admin/coder-sync";
import { clusterConfig, jobsClusterConfig, makeK8sClient } from "@/lib/k8s/client";
import { listTeamNamespaces } from "@/lib/jobs/namespaces";
import { syncTeamRosterQuietly } from "@/lib/jobs/team-roster";
import { syncWorkspacePolicyQuietly } from "@/lib/workspace-policy";
import { Notice } from "@/components/ui/form-message";

export const dynamic = "force-dynamic";

export default async function AdminPeoplePage() {
  // 게이트는 이 페이지가 직접 한다 — 실패하면 redirect 가 던져져 아래 데이터 읽기는 실행되지 않는다.
  // (layout 에만 맡기면 안 된다. 본인 id 도 여기서 얻는다.)
  const gate = await requireAdminPage();
  let users: AdminUserView[] = [];
  let error: string | null = null;
  try {
    users = await listUsers();
    await reconcileCoderStatus(adminCoder().coder, users, gate.userId, gate.email);
    // 읽기 시점 조정(정지 전파와 같은 자리). 어긋난 명부를 관리자가 사람 목록을 볼 때 바로잡는다.
    await Promise.all([syncTeamRosterQuietly(), syncWorkspacePolicyQuietly()]);
  } catch {
    error = "사용자 목록을 불러오지 못했습니다.";
  }

  // 팀 목록을 못 읽어도 사람 관리는 살아야 한다 — 팀 선택만 비활성화한다.
  let teams: string[] = [];
  let teamsError: string | null = null;
  // 배정 라우트와 같은 토큰 순서(잡 토큰 → 읽기 토큰). 어긋나면 목록은 보이는데 배정이 실패한다.
  const cfg = jobsClusterConfig() ?? clusterConfig();
  if (!cfg) {
    teamsError = "클러스터 접근이 설정되지 않아 팀을 배정할 수 없습니다.";
  } else {
    try {
      teams = await listTeamNamespaces(makeK8sClient(cfg));
    } catch {
      teamsError = "팀 목록을 불러오지 못해 팀을 배정할 수 없습니다.";
    }
  }

  return (
    <>
      <Notice tone="error" className="mb-4">{error}</Notice>
      <Notice className="mb-4">{teamsError}</Notice>
      <PeopleTable initial={users} meUserId={gate.userId} teams={teams} />
    </>
  );
}
