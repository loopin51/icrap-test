import { getPool } from "@/lib/db";
import type { CoderAdminClient, CoderAuditLog } from "@/lib/coder/admin-client";

// Coder 자체 감사 로그를 포털 감사 기록(platform.audit_log)으로 가져온다.
// 왜 필요한가: 연구원은 "열기" 로 받은 세션으로 Coder 웹 UI 에서 직접 워크스페이스를 만들고 켜고 끄고 지울 수 있고,
// 그 동작은 포털을 거치지 않아 포털 기록에 남지 않았다(2026-10-01~10-04 의 기록 공백이 그것이었다).
// Coder 감사 로그에는 화면 경로·Coder UI 경로 구분 없이 실행된 빌드와 그 결과(상태 코드)가 모두 남는다.
//
// 가져온 행은 detail.source = "coder" 이고 detail.coderAuditId 로 중복을 막는다(0009 의 유일 인덱스).
// created_at 은 Coder 의 시각이다 — 그래서 기록 화면은 id 가 아니라 시각 순으로 정렬한다(audit-list.ts).

export type CoderAuditTargetType = "user" | "workspace" | "template" | "system";

export interface ImportedAudit {
  actorUserId: string | null;
  action: string;
  targetType: CoderAuditTargetType;
  targetId: string;
  createdAt: string;
  detail: Record<string, unknown>;
}

const WORKSPACE_TYPES = new Set(["workspace", "workspace_build", "workspace_agent", "workspace_app", "workspace_proxy"]);
const USER_TYPES = new Set(["user", "api_key", "group", "organization_member"]);
const TEMPLATE_TYPES = new Set(["template", "template_version"]);

// 사람이 브라우저로 한 것인가. 포털은 서버에서 Coder 를 부르므로(node fetch) 브라우저 UA 가 아니다.
function fromBrowser(ua: string | undefined): boolean {
  return /Mozilla\//.test(ua ?? "");
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/**
 * Coder 감사 로그 한 줄 → 포털 감사 행. 가져오지 않을 줄이면 null.
 * ⚠️ api_key 는 거의 전부 포털 자신이 만든 것이다(관리자 세션 갱신, 연구원 토큰 발급·재발급). 그대로 가져오면
 *    기록이 잡음으로 덮인다. 브라우저에서 사람이 한 것(Coder 로그인 화면에서의 로그인, UI 에서의 토큰 발급)만 남긴다 —
 *    Coder 로그인 화면은 공개 도메인에 열려 있어 이것이 곧 보안 기록이다.
 */
export function fromCoderAudit(log: CoderAuditLog, actors: Map<string, { userId: string; email: string | null }>): ImportedAudit | null {
  if (log.resource_type === "api_key" && !fromBrowser(log.user_agent)) return null;

  const f = log.additional_fields ?? {};
  const failed = log.status_code >= 400;
  const action = `coder_${log.resource_type}_${log.action}${failed ? "_failed" : ""}`;
  const coderUser = log.user ?? null;
  const actor = coderUser ? actors.get(coderUser.id) ?? null : null;

  let targetType: CoderAuditTargetType = "system";
  let targetId = log.resource_id;
  if (WORKSPACE_TYPES.has(log.resource_type)) {
    targetType = "workspace";
    targetId = str(f.workspace_id) ?? log.resource_id;
  } else if (USER_TYPES.has(log.resource_type)) {
    targetType = "user";
    // api_key 의 resource_id 는 키 id 라 사람을 가리키지 않는다. 키 주인(행위자)을 대상으로 둔다.
    if (log.resource_type === "api_key" && coderUser) targetId = coderUser.id;
  } else if (TEMPLATE_TYPES.has(log.resource_type)) {
    targetType = "template";
  }

  const detail: Record<string, unknown> = {
    source: "coder",
    coderAuditId: log.id,
    coderUser: coderUser?.username ?? null,
    resourceType: log.resource_type,
    coderAction: log.action,
    statusCode: log.status_code,
  };
  const name = str(f.workspace_name) ?? str(log.resource_target);
  if (name) detail.name = name;
  if (str(f.workspace_owner)) detail.owner = f.workspace_owner;
  if (str(f.build_reason)) detail.buildReason = f.build_reason;
  if (str(f.build_number)) detail.buildNumber = f.build_number;
  if (log.ip) detail.ip = log.ip;
  if (fromBrowser(log.user_agent)) detail.userAgent = (log.user_agent ?? "").slice(0, 160);
  // 포털 사람과 이어지면 그 이메일을, 아니면 Coder 사용자 이름을 남긴다(Coder 의 admin 은 포털 관리 동작의 대리인이다).
  if (actor?.email) detail.actorEmail = actor.email;

  return { actorUserId: actor?.userId ?? null, action, targetType, targetId, createdAt: log.time, detail };
}

const PAGE = 200;
const MAX_PAGES = 50; // 첫 가져오기의 상한(1만 줄). 넘으면 다음에 이어서 가져온다.

/**
 * 마지막으로 가져온 시각의 하루 전부터(날짜 단위 검색이라 겹친다 — 유일 인덱스가 중복을 막는다) 최신 것까지 가져온다.
 * Coder 는 최신순으로 주므로, 한 쪽 전체가 이미 가져온 시각보다 오래됐으면 멈춘다.
 */
export async function importCoderAudit(coder: CoderAdminClient): Promise<{ fetched: number; imported: number }> {
  const db = getPool();
  const { rows: hw } = await db.query<{ last: Date | null }>(
    "select max(created_at) as last from platform.audit_log where detail->>'source' = 'coder'",
  );
  const last = hw[0]?.last ?? null;
  const dateFrom = last ? new Date(last.getTime() - 86_400_000).toISOString().slice(0, 10) : null;

  const { rows: idRows } = await db.query<{ coder_user_id: string; user_id: string; email: string | null }>(
    `select c.coder_user_id, c.user_id, u.email
       from platform.coder_identity c join auth.users u on u.id = c.user_id`,
  );
  const actors = new Map(idRows.map((r) => [r.coder_user_id, { userId: r.user_id, email: r.email }]));

  // ⚠️ 모든 쪽을 먼저 읽고 한 번에 넣는다. 쪽마다 넣으면, 중간 쪽에서 실패했을 때 최신 쪽만 들어가 기준 시각(max)이
  //    앞으로 나가 버리고, 아직 못 넣은 오래된 쪽은 다음 가져오기의 검색 범위 밖이 되어 영영 빠진다.
  const collected: CoderAuditLog[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { logs } = await coder.listAuditLogs({ dateFrom, offset: page * PAGE, limit: PAGE });
    collected.push(...logs);
    const oldest = logs.length ? Date.parse(logs[logs.length - 1].time) : NaN;
    if (logs.length < PAGE || (last && oldest < last.getTime())) break;
  }
  const entries = collected.map((l) => fromCoderAudit(l, actors)).filter((e): e is ImportedAudit => e !== null);
  let imported = 0;
  if (entries.length > 0) {
    const res = await db.query(
      `insert into platform.audit_log (actor_user_id, action, target_type, target_id, detail, created_at)
       select t.actor, t.action, t.target_type, t.target_id, t.detail, t.created_at
         from unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::timestamptz[])
              as t(actor, action, target_type, target_id, detail, created_at)
       on conflict do nothing`,
      [
        entries.map((e) => e.actorUserId),
        entries.map((e) => e.action),
        entries.map((e) => e.targetType),
        entries.map((e) => e.targetId),
        entries.map((e) => JSON.stringify(e.detail)),
        entries.map((e) => e.createdAt),
      ],
    );
    imported = res.rowCount ?? 0;
  }
  const fetched = collected.length;
  return { fetched, imported };
}
