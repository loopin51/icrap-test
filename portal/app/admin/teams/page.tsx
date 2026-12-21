import { listUsers } from "@/lib/admin/users";
import { collectTeamsOverview, type TeamsOverview } from "@/lib/admin/teams";
import { jobsClients } from "@/lib/jobs/http";
import { requireAdminPage } from "@/lib/admin/guard";
import { TeamCards } from "@/components/admin/team-cards";
import { Notice } from "@/components/ui/form-message";

export const dynamic = "force-dynamic";

// 게이트는 이 페이지가 직접 한다(layout 에만 맡기면 안 된다). 추가·제외는 PATCH /api/admin/users/[id] 가 각자 requireAdmin 을 다시 본다.
export default async function AdminTeamsPage() {
  await requireAdminPage();
  let overview: TeamsOverview | null = null;
  let error: string | null = null;

  const clients = jobsClients();
  if (!clients) {
    error = "잡 토큰(K8S_JOBS_TOKEN)이 설정되지 않아 팀을 읽을 수 없습니다.";
  } else {
    try {
      const users = await listUsers();
      overview = await collectTeamsOverview(users, clients.writer, clients.reader);
    } catch {
      error = "팀 목록을 불러오지 못했습니다.";
    }
  }

  return (
    <>
      <Notice tone="error" className="mb-4">{error}</Notice>
      {overview ? <TeamCards overview={overview} /> : null}
    </>
  );
}
