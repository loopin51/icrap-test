import { NextResponse } from "next/server";
import { userCoder } from "@/lib/http";
import { startWorkspace, stopWorkspace } from "@/lib/workspaces";
import { CoderError } from "@/lib/coder/client";
import { upstreamFailure } from "@/lib/http-errors";
import { userCoderFailureResponse } from "@/lib/admin/guard-recheck";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const ctx = await userCoder();
  if (!ctx) return userCoderFailureResponse();
  if (!/^[0-9a-fA-F-]{36}$/.test(params.id)) {
    return NextResponse.json({ error: "invalid workspace id" }, { status: 400 });
  }
  const { transition } = (await req.json()) as { transition?: string };
  if (transition !== "start" && transition !== "stop") return NextResponse.json({ error: "transition must be start|stop" }, { status: 400 });
  try {
    if (transition === "start") await startWorkspace(ctx.coder, params.id);
    else await stopWorkspace(ctx.coder, params.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = e instanceof CoderError ? 502 : 500;
    return upstreamFailure("api/workspaces/[id]/transition", e, { error: "transition_failed", status, passCoderMessage: true, detail: "워크스페이스를 시작·정지하지 못했습니다. 잠시 뒤 다시 시도하세요." });
  }
}
