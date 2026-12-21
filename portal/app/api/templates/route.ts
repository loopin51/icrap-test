import { NextResponse } from "next/server";
import { userCoder } from "@/lib/http";
import { listTemplateOptions } from "@/lib/workspaces";
import { CoderError } from "@/lib/coder/client";
import { upstreamFailure } from "@/lib/http-errors";
import { userCoderFailureResponse } from "@/lib/admin/guard-recheck";

export async function GET() {
  const ctx = await userCoder();
  if (!ctx) return userCoderFailureResponse();
  try {
    return NextResponse.json({ templates: await listTemplateOptions(ctx.coder) });
  } catch (e) {
    const status = e instanceof CoderError ? 502 : 500;
    return upstreamFailure("api/templates", e, { error: "templates_failed", status, detail: "템플릿 목록을 불러오지 못했습니다." });
  }
}
