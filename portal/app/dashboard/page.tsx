import { redirect } from "next/navigation";
import { userCoder } from "@/lib/http";
import { requireActiveUser, loginRedirectFor } from "@/lib/admin/guard";
import { listWorkspaceViews, listTemplateOptionsSafe, workspaceLimitFor } from "@/lib/workspaces";
import type { WorkspaceView, TemplateOption } from "@/lib/workspaces";
import { WorkspaceList } from "@/components/workspace-list";
import { attachReclaims } from "@/lib/admin/reclaim";
import { attachWaitReasons } from "@/lib/workspace-wait";
import { clusterConfig, makeK8sClient } from "@/lib/k8s/client";
import { getTeam } from "@/lib/jobs/teams";
import { jobNamespaceFor } from "@/lib/jobs/job-namespace";
import { ownerLocal } from "@/lib/jobs/manifest";
import { PageShell } from "@/components/page-shell";
import { Notice } from "@/components/ui/form-message";

export const dynamic = "force-dynamic";

export default async function Dashboard() {
  const gate = await requireActiveUser();
  if (!gate.ok) redirect(loginRedirectFor(gate));
  const admin = gate.profile.role === "admin";

  const ctx = await userCoder();
  let views: WorkspaceView[] = [];
  let templates: TemplateOption[] = [];
  let templatesError = false;
  let error: string | null = null;
  if (ctx) {
    try {
      views = (await attachReclaims(await listWorkspaceViews(ctx.coder, ctx.baseUrl))).items;
      const cfg = clusterConfig();
      views = await attachWaitReasons(views, cfg ? makeK8sClient(cfg) : null);
    } catch {
      error = "자원 서비스(Coder)에 연결할 수 없습니다.";
    }
    // 템플릿 조회 실패는 워크스페이스 목록과 분리한다 — 목록이 살아 있으면 정지·삭제는 계속 된다.
    // 목록 자체를 못 읽었으면 템플릿도 같은 Coder 이므로 굳이 더 묻지 않는다.
    if (!error) ({ templates, error: templatesError } = await listTemplateOptionsSafe(ctx.coder));
  }

  // 회수 예고 배너가 "어디로 옮기라" 고 말하려면 /shared 가 있어야 한다. 팀이 있거나 팀 없는 관리자면 붙는다(명부, lib/jobs/team-roster.ts).
  const team = await getTeam(gate.userId).catch(() => null);
  const sharedDir = jobNamespaceFor(team, admin) ? `/shared/users/${ownerLocal(gate.email)}` : null;

  return (
    <PageShell title="내 자원 현황" isAdmin={admin}>
      {error
        ? <Notice tone="error">{error} 잠시 후 새로고침하세요.</Notice>
        : <div className="rounded-xl border border-border bg-card"><WorkspaceList initial={views} templates={templates} templatesError={templatesError} sharedDir={sharedDir} limit={workspaceLimitFor(admin)} /></div>}
    </PageShell>
  );
}
