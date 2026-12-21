import { NextResponse } from "next/server";
import { userCoder } from "@/lib/http";
import { listWorkspaceViews, deleteWorkspace, isDeletable } from "@/lib/workspaces";
import { CoderError } from "@/lib/coder/client";
import { upstreamFailure } from "@/lib/http-errors";
import { userCoderFailureResponse } from "@/lib/admin/guard-recheck";
import { withAudit } from "@/lib/admin/audit";
import { listReclaims, clearReclaim } from "@/lib/admin/reclaim";

// 연구원이 자기 워크스페이스를 지운다(회수 예고에 스스로 응하는 경로이기도 하다).
// 관리자 삭제(/api/admin/workspaces/[id])와 같은 규칙: 먼저 정지, 감사 기록 먼저, 삭제 뒤 예고 정리.
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const ctx = await userCoder();
  if (!ctx) return userCoderFailureResponse();
  if (!/^[0-9a-fA-F-]{36}$/.test(params.id)) {
    return NextResponse.json({ error: "invalid workspace id" }, { status: 400 });
  }
  // 자기 목록(owner:me)에서만 찾는다 — Coder 역할과 무관하게 남의 워크스페이스는 여기서 404 가 된다.
  let target;
  try {
    target = (await listWorkspaceViews(ctx.coder, ctx.baseUrl)).find((w) => w.id === params.id);
  } catch (e) {
    const status = e instanceof CoderError ? 502 : 500;
    return upstreamFailure("api/workspaces/[id]", e, { error: "status_check_failed", status, detail: "워크스페이스 상태를 확인하지 못했습니다. 잠시 뒤 다시 시도하세요." });
  }
  if (!target) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!isDeletable(target)) {
    return NextResponse.json({ error: "must_stop_first", detail: "먼저 정지해야 삭제할 수 있습니다." }, { status: 409 });
  }
  const reclaim = await listReclaims([params.id]).then((m) => m.get(params.id)?.deadline ?? null, () => "unknown");
  try {
    await withAudit(
      { actorUserId: ctx.userId, action: "delete_own_workspace", targetType: "workspace", targetId: params.id, detail: { name: target.name, actorEmail: ctx.email, reclaimDeadline: reclaim } },
      () => deleteWorkspace(ctx.coder, params.id),
    );
    await clearReclaim(params.id).catch((e) => console.error("[reclaim] 삭제 뒤 예고 정리 실패:", (e as Error).message));
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = e instanceof CoderError ? 502 : 500;
    return upstreamFailure("api/workspaces/[id]", e, { error: "delete_failed", status, passCoderMessage: true, detail: "삭제하지 못했습니다. 잠시 뒤 다시 시도하고, 계속되면 관리자에게 문의하세요." });
  }
}
