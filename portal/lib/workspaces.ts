import type { CoderClient } from "./coder/client";
import type { CoderWorkspace } from "./coder/types";
import { parseTemplateSpec, type TemplateSpec } from "@/lib/template-spec";
import { ENVIRONMENT_PARAMETER, parseTemplateEnvironments, type TemplateEnvironments } from "@/lib/template-environment";

// Coder WorkspaceStatus 전체(전이 상태 포함) + 예상 밖 값 대비 unknown.
export type WorkspaceStatus =
  | "pending" | "starting" | "running" | "stopping" | "stopped"
  | "failed" | "canceling" | "canceled" | "deleting" | "deleted" | "unknown";
import type { ReclaimNotice } from "@/lib/admin/reclaim-shared";
// reclaim: 관리자의 회수 예고(없으면 null). 목록을 만든 뒤 라우트가 붙인다(lib/admin/reclaim 의 attachReclaims).
// agent: 빌드가 running 일 때만 의미가 있다(아니면 null). 워크스페이스는 Deployment 라, 빌드가 끝나도 파드가
// 자리를 못 잡으면 에이전트가 붙지 않은 채 "running" 으로 남는다 — 그 상태를 화면이 구분하게 한다.
// wait: 준비되지 않은 이유(lib/workspace-wait 가 파드를 읽어 붙인다). 못 읽으면 없다.
export type AgentReadiness = "ready" | "starting" | "down";
export interface WaitReason { kind: "no_gpu" | "no_capacity" | "no_storage" | "preempting" | "no_node" | "preparing" | "image" | "crashing" | "starting" | "no_response" | "quota" | "unknown"; text: string }
export interface WorkspaceView {
  id: string; name: string; ownerName: string; status: WorkspaceStatus; templateName: string; url: string;
  agent: AgentReadiness | null;
  wait?: WaitReason | null;
  reclaim?: ReclaimNotice | null;
  // 마지막 빌드가 템플릿 활성 버전보다 낡았는가. 시작하면 새 버전으로 갱신된다(startWorkspace).
  outdated?: boolean;
  // 시작 빌드를 고정할 버전(템플릿 비밀이 아닌 id). /api/v1 DTO 는 명시 변환이라 내보내지 않는다.
  templateActiveVersionId?: string | null;
}

const KNOWN: WorkspaceStatus[] = [
  "pending", "starting", "running", "stopping", "stopped",
  "failed", "canceling", "canceled", "deleting", "deleted",
];
// 전이 중(사용자 조작 불가) 상태 — UI 버튼 비활성 판단에 재사용.
export const TRANSITIONAL: WorkspaceStatus[] = ["pending", "starting", "stopping", "canceling", "deleting"];

// F7: 관리자 대시보드(lib/admin/workspaces.ts)도 같은 개념을 인코딩해야 한다 — 상태값이
// 곧 화면 버튼의 활성 조건이고, `latest_build` 가 없는 워크스페이스가 하나라도 섞이면
// 검증 없는 캐스트는 그대로 502 로 번진다. 두 번 인코딩하지 않도록 여기서 export 한다.
export function normalizeWorkspaceStatus(rawStatus: string | undefined | null): WorkspaceStatus {
  const s = rawStatus ?? "unknown";
  return (KNOWN as string[]).includes(s) ? (s as WorkspaceStatus) : "unknown";
}

// 연결됐고 시작 스크립트가 끝났으면(성공·실패·시간 초과 모두) 쓸 수 있다. 연결 중이면 시작 중,
// 끊겼거나 연결 시간 초과면 응답 없음. 에이전트가 여럿이면 첫 번째를 본다(템플릿은 하나뿐이다).
const USABLE_LIFECYCLE = new Set(["ready", "start_error", "start_timeout"]);
export function agentReadiness(w: Pick<CoderWorkspace, "latest_build">): AgentReadiness | null {
  if (w.latest_build?.status !== "running") return null;
  const agent = (w.latest_build.resources ?? []).flatMap((r) => r.agents ?? [])[0];
  if (!agent) return null;
  if (agent.status === "connected") {
    return !agent.lifecycle_state || USABLE_LIFECYCLE.has(agent.lifecycle_state) ? "ready" : "starting";
  }
  if (agent.status === "connecting") return "starting";
  return "down";
}

function toView(w: CoderWorkspace, baseUrl: string): WorkspaceView {
  const status = normalizeWorkspaceStatus(w.latest_build?.status);
  return {
    id: w.id, name: w.name, ownerName: w.owner_name, status, templateName: w.template_name,
    url: `${baseUrl}/@${w.owner_name}/${w.name}`, agent: agentReadiness(w),
    outdated: w.outdated === true, templateActiveVersionId: w.template_active_version_id ?? null,
  };
}

// 빌드는 끝났지만 아직 쓸 수 없는(자리 대기·준비 중·응답 없음) 워크스페이스. 화면이 계속 다시 읽어야
// 자리가 났을 때 저절로 바뀐다.
export function isWaiting(v: WorkspaceView): boolean {
  return v.status === "running" && v.agent !== null && v.agent !== "ready";
}

// 기다리는 워크스페이스의 배지 문구. 파드를 읽은 이유(wait)가 있으면 그것이 우선이다 — 에이전트가 down 이어도
// 파드가 아직 이미지를 받는 중이면(preparing) 배지는 "준비 중" 이어야 본문 문구와 어긋나지 않는다.
export function waitBadgeLabel(v: Pick<WorkspaceView, "agent" | "wait">): string {
  const kind = v.wait?.kind;
  if (kind === "no_gpu" || kind === "no_capacity" || kind === "no_storage") return "자리 대기";
  if (kind === "preempting") return "자리 비우는 중";
  if (kind === "quota") return "한도 초과";
  if (kind === "preparing") return "준비 중";
  return v.agent === "down" ? "응답 없음" : "준비 중";
}

// 관리자가 아닌 사용자가 가질 수 있는 워크스페이스 수. 정지된 것도 센다 — 정지해도 홈·/data 디스크는
// 그대로 차지하기 때문이다. 지우는 중인 것도 센다: 템플릿이 같은 한도를 **홈 PVC 개수**로 다시 검사하는데
// (coder-templates/*/main.tf), 삭제가 끝나기 전에는 그 PVC 가 남아 있다. 여기서 먼저 풀어 주면 생성은 받고
// 빌드가 템플릿에서 실패한다. 삭제는 수 초~수십 초면 끝난다(2026-09-29 실측 3~25초).
// ⚠️ 템플릿의 workspace_limit 과 같은 값이어야 한다(9개 파일).
export const RESEARCHER_WORKSPACE_LIMIT = 2;
export function workspaceLimitFor(isAdmin: boolean): number | null {
  return isAdmin ? null : RESEARCHER_WORKSPACE_LIMIT;
}
export function countsTowardLimit(v: Pick<WorkspaceView, "status">): boolean {
  return v.status !== "deleted";
}

// 사용자가 스스로 지울 수 있는 상태. 관리자 삭제와 같은 기준이다 — 실행 중인 것은 먼저 정지해야 한다.
export function isDeletable(v: Pick<WorkspaceView, "status">): boolean {
  return v.status === "stopped" || v.status === "failed";
}

// 전이 상태가 하나라도 남아 있으면 화면이 스스로 갱신돼야 한다 — 빌드는 비동기라
// 조작 직후의 한 번뿐인 refresh 로는 최종 상태(running/stopped)에 도달하지 못한다.
export function hasPendingTransition(views: WorkspaceView[]): boolean {
  return views.some((v) => TRANSITIONAL.includes(v.status));
}

// 상태 배지의 색 정책. DESIGN.md: 상태색은 "장식이 아니라 상태로만", 그리고 한 화면에
// saturated 한 상태색이 둘 이상 보이면 off-system 이다. 워크스페이스가 여러 개인 목록에서
// 상태마다 색을 칠하면 그 규칙을 바로 어긴다 → 정상 상태는 색이 아니라 **잉크 무게**로,
// 색은 사람이 조치해야 하는 실패 계열에만 쓴다.
export function statusBadgeVariant(status: WorkspaceStatus): "default" | "outline" | "destructive" {
  if (status === "running") return "default";       // badge-solid: 잉크 채움
  if (status === "failed" || status === "canceled") return "destructive"; // brick
  return "outline";
}

// "열기"(/api/workspaces/[id]/open)는 사용자의 Coder 토큰을 쿠키로 심어 로그인을 건너뛴다.
// 쿠키는 **호스트** 단위라(포트는 무관), 사용자가 포털에 접속한 호스트와 Coder 를 여는 호스트가
// 같아야 한다. 이 호스트에는 tailnet IP 말고 MagicDNS 이름(lab-host)으로도 들어오므로
// 설정값 CODER_URL 의 호스트를 고집하면 그 경우 쿠키가 전달되지 않아 Coder 로그인 화면이 뜬다.
// → 스킴/포트는 설정값에서, 호스트는 **요청이 온 곳**에서 가져온다.
// (Coder 는 Host 가 달라도 정상 응답하고 CSP connect-src 에 해당 호스트를 스스로 추가한다 — 실측)
export function coderBaseForHost(coderUrl: string, requestHost: string | null | undefined): string {
  if (!requestHost) return coderUrl;
  try {
    const configured = new URL(coderUrl);
    const incoming = new URL(`http://${requestHost}`);
    if (!incoming.hostname) return coderUrl;
    configured.hostname = incoming.hostname;
    return configured.origin;
  } catch {
    return coderUrl;
  }
}

export async function listWorkspaceViews(coder: CoderClient, baseUrl: string): Promise<WorkspaceView[]> {
  return (await coder.listMyWorkspaces()).map((w) => toView(w, baseUrl));
}
// 시작은 템플릿의 **활성 버전**에 고정한다. 고정하지 않으면 Coder 는 직전 빌드의 버전을 재사용해서
// 옛 버전 워크스페이스가 영원히 갱신되지 않는다(2026-10-05 실측, Coder v2.35.1) — 새 템플릿 버전의
// 보안 수정이 기존 워크스페이스에 닿지 않는다. 홈 PVC 는 유지된다. 정지·삭제 빌드에는 쓰지 않는다.
// activeVersionId: 목록을 이미 읽은 호출자는 그 값을 넘긴다(추가 호출 없음). undefined 면 워크스페이스를
// 한 번 조회한다. 알 수 없으면(null) 예전처럼 그냥 시작한다 — 버전을 못 알아서 시작이 막히면 안 된다.
export async function startWorkspace(coder: CoderClient, id: string, activeVersionId?: string | null): Promise<void> {
  let versionId = activeVersionId;
  if (versionId === undefined) {
    try {
      versionId = (await coder.getWorkspace(id)).template_active_version_id ?? null;
    } catch (e) {
      console.error(`[workspaces] 활성 템플릿 버전을 읽지 못했다(${id}): ${(e as Error).message}`);
      versionId = null;
    }
  }
  if (!versionId) {
    console.warn(`[workspaces] 활성 템플릿 버전을 알 수 없어 고정 없이 시작한다(${id}).`);
    await coder.setTransition(id, "start");
    return;
  }
  await coder.setTransition(id, "start", { templateVersionId: versionId });
}

// 시작하면 새 버전으로 갱신된다는 안내를 보일 대상: 정지됐고 낡은 워크스페이스뿐이다.
export function showsUpdateOnStartHint(v: Pick<WorkspaceView, "status" | "outdated">): boolean {
  return v.status === "stopped" && v.outdated === true;
}
export const UPDATE_ON_START_HINT = "시작하면 새 버전으로 갱신됩니다(홈·데이터는 유지)";
export async function stopWorkspace(coder: CoderClient, id: string): Promise<void> { await coder.setTransition(id, "stop"); }
export async function deleteWorkspace(coder: CoderClient, id: string): Promise<void> { await coder.setTransition(id, "delete"); }
// environment: 템플릿의 "환경" 파라미터 값(lib/template-environment.ts). 없으면 싣지 않아 템플릿 기본값(AI)이 된다.
// 선택지 밖의 값은 Coder 가 400 으로 거부한다(라우트가 그 사유를 그대로 보여 준다).
export async function createFromTemplate(coder: CoderClient, baseUrl: string, input: { templateId: string; name: string; environment?: string | null }): Promise<WorkspaceView> {
  const { environment, ...rest } = input;
  const parameters = environment ? [{ name: ENVIRONMENT_PARAMETER, value: environment }] : undefined;
  return toView(await coder.createWorkspace(parameters ? { ...rest, parameters } : rest), baseUrl);
}

// environments: 고를 수 있는 작업 환경(이미지). 템플릿에 환경 파라미터가 없거나 못 읽으면 null 이다.
export interface TemplateOption { id: string; name: string; displayName: string; spec: TemplateSpec | null; environments: TemplateEnvironments | null }

export async function listTemplateOptions(coder: CoderClient): Promise<TemplateOption[]> {
  const me = await coder.getMe();
  const org = me.organization_ids[0];
  if (!org) throw new Error("coder user has no organization");
  const templates = await coder.listTemplates(org);
  // 스펙은 **부가 정보**다. 한 템플릿의 조회가 실패해도 목록 전체가 죽으면 안 된다 —
  // 스펙을 못 읽었다고 워크스페이스를 못 만들게 되는 것이 훨씬 나쁘다.
  // ⚠️ 이 catch 는 네트워크/HTTP 실패뿐 아니라 parseTemplateSpec 자체의 잠재 버그도 함께
  // 삼킨다. 의도된 절충이다: Coder 가 200 과 함께 배열이 아닌 몸체를 주는 등 예상 밖의
  // 응답을 하면 순회 중 여기서 던져지고, 그 템플릿만 spec: null 로 저하되어 대시보드 전체가
  // 500 이 되는 것을 막는다. 대가는 진짜 파싱 버그도 조용히 spec: null 로 가려질 수 있다는
  // 것 — 스펙이 안 보이면 이 catch 부터 의심할 것.
  return Promise.all(templates.map(async (t) => {
    // 환경(작업 이미지)도 스펙과 같은 부가 정보다. 못 읽으면 선택지 없이(= 템플릿 기본값으로) 만든다.
    // 두 조회는 서로 기다리지 않는다 — 실패도 항목마다, 조회마다 따로 격리된다.
    // async 함수로 감싸 동기 throw(파서 버그 등)도 거부로 바꾼다. 안 감싸면 Promise.all 전체가 깨진다.
    const [specResult, envResult] = await Promise.allSettled([
      (async () => parseTemplateSpec(await coder.listTemplateVersionResources(t.active_version_id)))(),
      (async () => parseTemplateEnvironments(await coder.listTemplateVersionParameters(t.active_version_id)))(),
    ]);
    const spec: TemplateSpec | null = specResult.status === "fulfilled" ? specResult.value : null;
    const environments: TemplateEnvironments | null = envResult.status === "fulfilled" ? envResult.value : null;
    return { id: t.id, name: t.name, displayName: t.display_name, spec, environments };
  }));
}

// 템플릿 목록은 "새로 만들기" 에만 필요하다. 이 조회(getMe·organization·listTemplates)가 실패해도 이미 읽은
// 워크스페이스 목록을 가리면 안 된다 — 돌고 있는 GPU 워크스페이스를 정지·삭제하지 못하게 된다.
// 던지지 않고 실패를 값으로 돌려줘 호출자가 생성 영역에만 오류를 보이게 한다.
export async function listTemplateOptionsSafe(coder: CoderClient): Promise<{ templates: TemplateOption[]; error: boolean }> {
  try {
    return { templates: await listTemplateOptions(coder), error: false };
  } catch {
    return { templates: [], error: true };
  }
}
