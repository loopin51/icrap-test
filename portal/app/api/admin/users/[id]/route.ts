import { NextResponse } from "next/server";
import { requireAdmin, gateResponse } from "@/lib/admin/guard";
import { upstreamFailure, logUpstream } from "@/lib/http-errors";
import { isParseableTimestamp } from "@/lib/admin/profiles";
import { updateUser, AdminGuardError } from "@/lib/admin/users";
import { deleteUser, DeleteBlockedError } from "@/lib/admin/delete-user";
import { adminCoder } from "@/lib/http";
import { planCoderSync, applyCoderSync } from "@/lib/admin/coder-sync";
import { clusterConfig, jobsClusterConfig, makeK8sClient } from "@/lib/k8s/client";
import { listTeamNamespaces } from "@/lib/jobs/namespaces";
import { assignTeam } from "@/lib/jobs/teams";
import { syncTeamRosterQuietly } from "@/lib/jobs/team-roster";
import { syncWorkspacePolicyQuietly } from "@/lib/workspace-policy";

type Ctx = { params: { id: string } };

const CODER_PROPAGATION_FAILED = "Coder 계정에 상태를 전파하지 못했습니다. 서버 로그를 확인하세요.";
const ROLES = ["researcher", "admin"];
const STATUSES = ["pending", "active", "suspended"];

export async function PATCH(req: Request, { params }: Ctx) {
  const gate = await requireAdmin();
  if (!gate.ok) return gateResponse(gate);
  const body = (await req.json().catch(() => ({}))) as { role?: string; status?: string; expiresAt?: string | null; team?: unknown };
  if (body.role !== undefined && !ROLES.includes(body.role)) return NextResponse.json({ error: "bad role" }, { status: 400 });
  if (body.status !== undefined && !STATUSES.includes(body.status)) return NextResponse.json({ error: "bad status" }, { status: 400 });
  // F4: Postgres 는 'yesterday'/'epoch'/'-infinity' 같은 값을 받아들이지만 JS Date 는
  // 못 읽는다 — effectiveStatus() 가 NaN 을 만나 강등 판정을 건너뛰기 전에 여기서 막는다.
  if (body.expiresAt !== undefined && body.expiresAt !== null && !isParseableTimestamp(body.expiresAt)) {
    return NextResponse.json({ error: "bad expiresAt" }, { status: 400 });
  }
  if (body.team !== undefined && body.team !== null && typeof body.team !== "string") {
    return NextResponse.json({ error: "bad team" }, { status: 400 });
  }

  // 팀 배정은 "자기 자신의 권한 변경 금지" 규칙 밖이다 — 팀이 있는 관리자는 자기 팀 큐를 쓰므로 스스로 팀을 고를 수 있어야 한다(팀이 없으면 관리자 큐).
  // 그래서 updateUser 에 섞지 않고 먼저 따로 처리한다.
  if (body.team !== undefined) {
    const team = body.team as string | null;
    if (team !== null) {
      // 팀의 원천은 k8s 네임스페이스 라벨이다. 확인할 수 없으면 배정하지 않는다(닫는 쪽).
      // 잡 토큰을 먼저 쓴다 — portal-reader 가 2026-12-03 에 먼저 만료돼도 배정이 죽으면 안 된다(F2).
      const cfg = jobsClusterConfig() ?? clusterConfig();
      if (!cfg) return NextResponse.json({ error: "cluster_not_configured" }, { status: 503 });
      let teams: string[];
      try {
        teams = await listTeamNamespaces(makeK8sClient(cfg));
      } catch (e) {
        return upstreamFailure("api/admin/users/[id]", e, { error: "cluster_unreachable", status: 502, detail: "클러스터에 연결하지 못해 팀을 확인할 수 없습니다. 서버 로그를 확인하세요." });
      }
      if (!teams.includes(team)) return NextResponse.json({ error: "bad team", detail: `없는 팀입니다: ${team}` }, { status: 400 });
    }
    try {
      await assignTeam(gate.userId, gate.email, params.id, team);
    } catch (e) {
      return upstreamFailure("api/admin/users/[id]", e, { error: "assign_team_failed", status: 500, detail: "팀을 배정하지 못했습니다. 서버 로그를 확인하세요." });
    }
    // 워크스페이스가 읽는 팀 명부를 맞춘다. 실패해도 배정은 이미 됐다 — 되돌리지 않고 알린다.
    const roster = await syncTeamRosterQuietly();
    if (body.role === undefined && body.status === undefined && body.expiresAt === undefined) {
      if (!roster.ok) {
        // 원문(roster.reason)은 syncTeamRosterQuietly 가 이미 로그에 남겼다.
        return NextResponse.json({ ok: true, degraded: ["roster"], detail: "워크스페이스 팀 명부를 갱신하지 못했습니다. 서버 로그를 확인하세요." });
      }
      return NextResponse.json({ ok: true });
    }
  }
  const patch = { role: body.role, status: body.status, expiresAt: body.expiresAt };
  try {
    const result = await updateUser(gate.userId, gate.email, params.id, patch as never);
    // 역할이 바뀌면 템플릿이 읽는 두 명부를 맞춘다: 개수 제한 면제, 그리고 팀 없는 관리자의 /shared(관리자 볼륨).
    // 실패해도 생성 라우트가 다시 맞춘다.
    if (body.role !== undefined) await Promise.all([syncWorkspacePolicyQuietly(), syncTeamRosterQuietly()]);
    // 상태가 안 바뀌었으면 Coder 를 건드리지 않는다(role 만 바꾼 경우).
    if (result.before === result.after) return NextResponse.json({ ok: true });
    const target = { userId: params.id, email: result.email, coderUserId: result.coderUserId, status: result.after };
    try {
      const { coder } = adminCoder();
      const { actions, missing } = planCoderSync([target], await coder.listAllUsers());
      // F1: 이 사람의 coderUserId 가 Coder 목록에 없으면(지워졌거나 200명 상한 밖) 아무 일도
      // 안 하고 조용히 ok:true 를 주면 안 된다 — 정지 전파가 안 됐다는 사실을 실어 보낸다.
      if (missing.length > 0) {
        return NextResponse.json({ ok: true, degraded: ["coder"], detail: "Coder 계정을 찾을 수 없어 전파하지 못했습니다." });
      }
      const out = await applyCoderSync(coder, actions, "propagated", gate.userId, gate.email);
      if (out.failed.length > 0) {
        // ⚠️ 프로필 변경은 되돌리지 않는다 — 그것만으로도 포털 접근은 막힌다. 다만 Coder 가
        // 살아 있는 상태를 성공으로 보고하면 안 되므로 부분 실패를 실어 보낸다.
        console.error("[api/admin/users/[id]] coder status propagation failed:", out.failed[0].message);
        return NextResponse.json({ ok: true, degraded: ["coder"], detail: CODER_PROPAGATION_FAILED });
      }
    } catch (e) {
      logUpstream("api/admin/users/[id]", "coder_propagation_failed", e);
      return NextResponse.json({ ok: true, degraded: ["coder"], detail: CODER_PROPAGATION_FAILED });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof AdminGuardError) return NextResponse.json({ error: e.code, detail: e.message }, { status: 409 });
    return upstreamFailure("api/admin/users/[id]", e, { error: "update_failed", status: 500, detail: "변경하지 못했습니다. 서버 로그를 확인하세요." });
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const gate = await requireAdmin();
  if (!gate.ok) return gateResponse(gate);
  try {
    await deleteUser(gate.userId, gate.email, params.id, adminCoder().coder);
    return NextResponse.json({ ok: true });
  } catch (e) {
    // 워크스페이스가 남아 이유로 막혔으면 그 이름을 돌려준다 — 관리자가 무엇을 정리해야
    // 하는지 화면에서 바로 알 수 있어야 한다.
    if (e instanceof DeleteBlockedError) {
      return NextResponse.json({ error: "workspaces_remain", workspaces: e.workspaces, detail: e.message }, { status: 409 });
    }
    if (e instanceof AdminGuardError) return NextResponse.json({ error: e.code, detail: e.message }, { status: 409 });
    return upstreamFailure("api/admin/users/[id]", e, { error: "delete_failed", status: 500, detail: "삭제하지 못했습니다. 서버 로그를 확인하세요." });
  }
}
