import { NextResponse } from "next/server";
import { gateResponse, type GateResult } from "@/lib/admin/guard";
import { clusterConfig, jobsClusterConfig, makeK8sClient, K8sError } from "@/lib/k8s/client";
import { upstreamFailure } from "@/lib/http-errors";
import { listJobNamespaces, type K8sReader } from "./namespaces";
import { jobNamespaceFor } from "./job-namespace";
import type { K8sWriter } from "./submit";
import { getTeam } from "./teams";
import { parseJobInput } from "./validate";
import { submitJob, JobSubmitError } from "./submit";
import type { Priority } from "./types";

// 잡 목록은 5초마다 폴링된다. 앞단 프록시가 붙는 순간 캐시에 먹혀 화면이 굳지 않도록 명시한다
// (app/api/cluster/route.ts 와 같은 이유). 오류 응답에도 붙인다.
const NO_STORE = { "Cache-Control": "no-store" };

export function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function gateFail(gate: Extract<GateResult, { ok: false }>): NextResponse {
  const res = gateResponse(gate);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export interface JobsClients { writer: K8sWriter; reader: K8sReader | null; jobsToken: string }

// 잡 토큰(쓰기)과 읽기 토큰은 따로 설정된다. 잡 토큰이 없으면 잡 기능 전체가 설정 누락이다.
// 읽기 토큰은 이제 GPU 클래스 계산(노드 조회)에만 쓴다 — 팀 ns 목록은 잡 토큰의 ClusterRole 로 읽는다
// (F2). 없으면 GPU 잡만 막히고 목록·취소·로그·CPU 잡은 살아야 한다.
export function jobsClients(): JobsClients | null {
  const jcfg = jobsClusterConfig();
  if (!jcfg) return null;
  const rcfg = clusterConfig();
  return { writer: makeK8sClient(jcfg), reader: rcfg ? makeK8sClient(rcfg) : null, jobsToken: jcfg.token };
}

export const notConfigured = () => json({ error: "jobs_not_configured" }, 503);

// 업스트림 원문(내부 주소·서비스 계정 이름)은 로그로만 남기고 응답에는 코드와 고정 문구만 싣는다 — 이 라우트는
// 연구원도 부른다. 화면은 코드별 문구(LOAD_ERROR/SUBMIT_ERROR_TEXT)를 쓴다.
export function k8sFailure(e: unknown, tag = "api/jobs"): NextResponse {
  if (e instanceof K8sError && (e.status === 401 || e.status === 403)) {
    return upstreamFailure(tag, e, { error: "jobs_token_expired", status: 502, detail: "잡 기능의 클러스터 접근 토큰이 만료됐습니다. 관리자에게 알려 주세요.", headers: NO_STORE });
  }
  return upstreamFailure(tag, e, { error: "cluster_unreachable", status: 502, detail: "클러스터에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.", headers: NO_STORE });
}

/** 예상하지 못한 내부 오류(k8s 도 아닌 것). */
export function internalFailure(e: unknown, tag = "api/jobs"): NextResponse {
  return upstreamFailure(tag, e, { error: "internal", status: 500, detail: "처리 중 오류가 발생했습니다. 잠시 뒤 다시 시도하세요.", headers: NO_STORE });
}

// 경로의 ns 가 잡 ns(팀·관리자)인지 본다. 아니면 404 응답을, 맞으면 null 을 준다.
// ⚠️ portal-reader(clients.reader)가 아니라 잡 토큰(clients.writer)으로 읽는다 — reader 가
// 2026-12-03 에 먼저 만료돼도 잡 토큰이 살아 있는 한 목록·취소·로그가 죽지 않아야 한다
// (terraform/modules/portal-jobs 의 ClusterRole `namespaces` get/list, F2).
export async function checkJobNamespace(clients: JobsClients, ns: string): Promise<NextResponse | null> {
  let namespaces: string[];
  try {
    namespaces = await listJobNamespaces(clients.writer);
  } catch (e) {
    return k8sFailure(e);
  }
  return namespaces.includes(ns) ? null : json({ error: "not_found" }, 404);
}

// 연구원·관리자 제출이 공유한다. 달라지는 것은 priority·maxRuntimeHours 뿐이고 그 값은 호출자가 정한다
// — 연구원 라우트는 본문을 보지 않고 상수를 넘긴다.
export async function handleSubmit(
  gate: Extract<GateResult, { ok: true }>,
  body: unknown,
  extras: { priority: Priority; maxRuntimeHours: number },
): Promise<NextResponse> {
  const parsed = parseJobInput(body);
  if (!parsed.ok) return json({ error: "bad_input", detail: parsed.error }, 400);

  const clients = jobsClients();
  if (!clients) return notConfigured();

  let team: string | null;
  try {
    team = await getTeam(gate.userId);
  } catch (e) {
    return upstreamFailure("api/jobs", e, { error: "team_lookup_failed", status: 500, detail: "팀 정보를 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.", headers: NO_STORE });
  }
  // 팀이 있으면 팀, 팀이 없는 관리자는 관리자 큐(spec 2026-10-17-admin-without-team). 연구원은 팀이 있어야 한다.
  const target = jobNamespaceFor(team, gate.profile.role === "admin");
  if (!target) return json({ error: "team_not_assigned" }, 409);

  // 네임스페이스는 본인의 팀 소속(또는 관리자 큐)으로만 정한다. 그 ns 가 실제 잡 ns 인지도 확인한다.
  const bad = await checkJobNamespace(clients, target.namespace);
  if (bad) {
    if (bad.status !== 404) return bad;
    const detail = target.queue === "admin" ? `관리자 잡 네임스페이스 ${target.namespace} 가 없습니다` : `배정된 팀 ${target.namespace} 의 네임스페이스가 없습니다`;
    return json({ error: "team_misconfigured", detail }, 409);
  }

  try {
    const out = await submitJob({
      writer: clients.writer, reader: clients.reader, input: parsed.input,
      actorUserId: gate.userId, actorEmail: gate.email, team: target.namespace,
      priority: extras.priority, maxRuntimeHours: extras.maxRuntimeHours,
    });
    return json(out, 201);
  } catch (e) {
    // JobSubmitError.message 는 우리가 쓴 문구다(업스트림 원문은 e.upstream — 로그로만).
    if (e instanceof JobSubmitError) {
      if (e.upstream) console.error(`[api/jobs] ${e.code}:`, e.upstream);
      return json({ error: e.code, detail: e.message }, e.status);
    }
    if (e instanceof K8sError) return k8sFailure(e);
    return internalFailure(e);
  }
}
