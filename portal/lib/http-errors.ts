import { NextResponse } from "next/server";
import { CoderError } from "@/lib/coder/request";

/**
 * 업스트림(Coder·k8s·Postgres·GoTrue) 실패를 브라우저에 돌려줄 때 쓰는 공용 규칙.
 *
 * 업스트림 오류 원문에는 내부 호스트·IP·서비스 계정 이름·SQL 조각이 든다. 이 라우트들은 공개 도메인으로도
 * 열려 있으므로 원문은 **로그에만** 남기고, 응답에는 안정된 `error` 코드와 우리가 쓴 고정 문구만 싣는다
 * (`/api/cluster`·`/api/v1` 과 같은 규칙).
 *
 * ⚠️ 우리 도메인 메시지(개수 제한 문구, 입력 검증, AdminGuardError·DeleteBlockedError·ReclaimInputError,
 *    JobSubmitError)는 업스트림 원문이 아니므로 이 함수를 거치지 않고 그대로 싣는다.
 * ⚠️ 감사 기록(`recordAudit` 의 detail.message)은 HTTP 응답이 아니라 관리자 전용 DB 행이다 — 원문을 남겨 둔다.
 */

export function upstreamMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function upstreamStatus(e: unknown): number | undefined {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : undefined;
}

/** `[tag] code (status=…): 원문` 한 줄. 응답에는 쓰지 않는다. */
export function logUpstream(tag: string, code: string, e: unknown): void {
  console.error(`[${tag}] ${code} (status=${upstreamStatus(e) ?? "none"}):`, upstreamMessage(e));
}

const CODER_MESSAGE_MAX = 200;

/**
 * Coder 가 400/409 로 거부했을 때의 `message` 만 연구원에게 보여 줄 수 있다("Workspace with name X already exists" 류).
 * CoderError 의 message 는 응답 본문의 `message`(없으면 statusText)뿐이라 URL·요청 정보가 들어 있지 않다
 * (lib/coder/request.ts). 5xx·네트워크 오류·401/403 은 절대 통과시키지 않는다.
 * 한 줄·길이 상한을 둬 이상하게 긴 본문이 그대로 나가지 않게 한다. 쓸 수 없으면 null.
 */
export function coderUserMessage(e: unknown): string | null {
  if (!(e instanceof CoderError) || (e.status !== 400 && e.status !== 409)) return null;
  // eslint-disable-next-line no-control-regex
  const msg = e.message.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!msg || msg.length > CODER_MESSAGE_MAX) return null;
  return msg;
}

export interface FailureSpec {
  /** 안정된 오류 코드(UI 가 이 값으로 분기한다). */
  error: string;
  status: number;
  /** 우리가 쓴 고정 한국어 문구. 생략하면 detail 필드를 싣지 않는다(UI 가 코드별 기본 문구를 쓴다). */
  detail?: string;
  /** true 면 Coder 400/409 의 message 를 detail 로 쓴다(coderUserMessage 가 통과시킨 것만). */
  passCoderMessage?: boolean;
  /** 응답 본문에 더할 필드(예: workspaces, limit). 업스트림 값을 넣지 말 것. */
  extra?: Record<string, unknown>;
  headers?: HeadersInit;
}

/** 원문은 로그로, 응답에는 코드와 고정 문구만. */
export function upstreamFailure(tag: string, e: unknown, spec: FailureSpec): NextResponse {
  logUpstream(tag, spec.error, e);
  const detail = (spec.passCoderMessage ? coderUserMessage(e) : null) ?? spec.detail;
  return NextResponse.json(
    { error: spec.error, ...(detail !== undefined ? { detail } : {}), ...(spec.extra ?? {}) },
    { status: spec.status, headers: spec.headers },
  );
}
