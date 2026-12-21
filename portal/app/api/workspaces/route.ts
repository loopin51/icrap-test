import { NextResponse } from "next/server";
import { userCoder } from "@/lib/http";
import { listWorkspaceViews, createFromTemplate, workspaceLimitFor, countsTowardLimit } from "@/lib/workspaces";
import { CoderError } from "@/lib/coder/client";
import { upstreamFailure } from "@/lib/http-errors";
import { userCoderFailureResponse } from "@/lib/admin/guard-recheck";
import { syncTeamRosterQuietly } from "@/lib/jobs/team-roster";
import { syncWorkspacePolicyQuietly } from "@/lib/workspace-policy";
import { withKeyLock } from "@/lib/key-lock";
import { attachReclaims } from "@/lib/admin/reclaim";
import { attachWaitReasons } from "@/lib/workspace-wait";
import { clusterConfig, makeK8sClient } from "@/lib/k8s/client";
import { isEnvironmentValue } from "@/lib/template-environment";

export async function GET() {
  const ctx = await userCoder();
  if (!ctx) return userCoderFailureResponse();
  try {
    // 회수 예고를 붙인다. 화면이 3초마다 이것을 다시 읽으므로 예고가 걸리면 곧바로 배너가 뜬다.
    const { items } = await attachReclaims(await listWorkspaceViews(ctx.coder, ctx.baseUrl));
    // 자리 대기·준비 중인 워크스페이스에만 파드를 읽어 이유를 붙인다(읽기 토큰, 실패해도 목록은 산다).
    const cfg = clusterConfig();
    return NextResponse.json({ workspaces: await attachWaitReasons(items, cfg ? makeK8sClient(cfg) : null) });
  } catch (e) {
    const status = e instanceof CoderError ? 502 : 500;
    return upstreamFailure("api/workspaces", e, { error: "coder_unreachable", status, detail: "워크스페이스 목록을 불러오지 못했습니다. 잠시 뒤 다시 시도하세요." });
  }
}

export async function POST(req: Request) {
  const ctx = await userCoder();
  if (!ctx) return userCoderFailureResponse();
  const body = (await req.json()) as { templateId?: string; name?: string; environment?: unknown };
  const { templateId, name } = body;
  if (!templateId || !name) return NextResponse.json({ error: "templateId and name required" }, { status: 400 });
  // 환경(작업 이미지)은 선택이다. 없으면 템플릿 기본값(AI)이 된다. 선택지 안에 있는지는 Coder 가 다시 확인한다
  // (밖이면 400 이고 그 사유를 그대로 보여 준다). 여기서는 모양만 본다 — 임의 문자열을 Coder 로 넘기지 않는다.
  const environment = body.environment ?? null;
  if (environment !== null && !isEnvironmentValue(environment)) {
    return NextResponse.json({ error: "invalid_environment", detail: "알 수 없는 환경입니다. 페이지를 새로고침한 뒤 다시 고르세요." }, { status: 400 });
  }
  // 템플릿이 팀 명부로 /shared 를 붙이고, 개수 제한의 면제 명부로 관리자를 가린다. 팀 배정·관리자 지정 뒤에
  // Coder 계정이 생긴 사람은 명부에 아직 없으므로 만들기 직전에 맞춘다. 실패해도 생성은 막지 않는다 —
  // /shared 만 빠지거나, 관리자가 템플릿에서 2개에 막힌다.
  await Promise.all([syncTeamRosterQuietly(), syncWorkspacePolicyQuietly()]);
  // "세고 → 만든다" 사이에 같은 사람의 다른 생성이 끼면 둘 다 통과한다. 사람마다 한 번에 하나씩 돌린다.
  return withKeyLock(ctx.userId, async () => {
    // 관리자가 아니면 개수를 제한한다. 서버에서 막는다 — 화면의 버튼 비활성만 믿으면 API 를 직접 부르는
    // 경로가 그대로 뚫린다. 목록을 못 읽으면 만들지 않는다(세지 못한 채 열어 주면 그것이 우회로다).
    const limit = workspaceLimitFor(ctx.isAdmin === true);
    if (limit !== null) {
      let count: number;
      try {
        count = (await listWorkspaceViews(ctx.coder, ctx.baseUrl)).filter(countsTowardLimit).length;
      } catch (e) {
        return upstreamFailure("api/workspaces", e, { error: "coder_unreachable", status: 502, detail: "워크스페이스 개수를 확인하지 못했습니다. 잠시 뒤 다시 시도하세요." });
      }
      if (count >= limit) {
        return NextResponse.json(
          { error: "workspace_limit", limit, detail: `워크스페이스는 ${limit}개까지 만들 수 있습니다. 정지한 것도 개수에 들어가므로, 쓰지 않는 것을 삭제한 뒤(삭제가 끝난 뒤) 다시 만드세요.` },
          { status: 409 },
        );
      }
    }
    try {
      const view = await createFromTemplate(ctx.coder, ctx.baseUrl, { templateId, name, environment });
      return NextResponse.json({ workspace: view }, { status: 201 });
    } catch (e) {
      const status = e instanceof CoderError ? 502 : 500;
      // Coder 가 400/409 로 거부한 사유(이름 중복 등)는 연구원이 고칠 수 있으므로 그 message 만 통과시킨다.
      return upstreamFailure("api/workspaces", e, { error: "create_failed", status, passCoderMessage: true, detail: "워크스페이스를 만들지 못했습니다. 잠시 뒤 다시 시도하고, 계속되면 관리자에게 문의하세요." });
    }
  });
}
