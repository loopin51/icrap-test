import { getPool } from "@/lib/db";

// 감사 기록 조회(/admin/audit). 쓰기는 lib/admin/audit.ts 가 한다 — 이 모듈은 읽기만 한다.
// 기록은 덧붙이기 전용이므로 여기에도 수정·삭제 경로를 두지 않는다.

export const PAGE_SIZE = 50;

// template·system 은 Coder 감사 로그에서 가져온 행에만 있다(lib/admin/coder-audit.ts).
const TARGET_TYPES = ["user", "workspace", "job", "template", "system"] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

export interface AuditFilter {
  actor: string | null;       // 이메일 부분 일치
  action: string | null;      // 기본 동작 이름(실패 행도 함께 걸린다)
  targetType: string | null;
  from: string | null;        // 이 시각 이후(포함)
  to: string | null;          // 이 시각 이전
  before: string | null;      // 커서: "<created_at ISO 마이크로초>_<id>" — 이 행보다 오래된 행
}

export interface AuditRow {
  /** bigserial 이라 문자열로 다룬다 — number 로 바꾸면 커서가 정밀도를 잃는다. */
  id: string;
  /** 다음 쪽 커서. 시각은 DB 의 마이크로초까지 담는다 — 밀리초로 자르면 같은 밀리초의 행을 건너뛴다. */
  cursor: string;
  createdAt: string;
  action: string;
  /** `_failed` 를 뗀 이름. 화면이 실패 행에도 같은 라벨을 붙일 수 있게 한다. */
  baseAction: string;
  failed: boolean;
  targetType: string;
  targetId: string;
  /** 대상의 사람이 읽을 이름. 삭제 기록은 대상 행이 이미 없어서 이 값이 유일한 단서다. */
  targetLabel: string | null;
  actorEmail: string | null;
  /** 계정이 지워져 조인이 비었고 detail 로 채웠다는 뜻. */
  actorDeleted: boolean;
  detail: Record<string, unknown>;
}

export interface AuditPage { rows: AuditRow[]; nextCursor: string | null }

const FAILED_SUFFIX = "_failed";

export function toAuditRow(r: Record<string, unknown>): AuditRow {
  const detail = (r.detail as Record<string, unknown> | null) ?? {};
  const action = String(r.action ?? "");
  const failed = action.endsWith(FAILED_SUFFIX);
  const joined = (r.actor_email as string | null) ?? null;
  const fallback = typeof detail.actorEmail === "string" ? detail.actorEmail : null;
  const label = [detail.email, detail.name].find((v) => typeof v === "string" && v.length > 0);

  return {
    id: String(r.id),
    cursor: `${String(r.cursor_ts ?? "")}_${String(r.id)}`,
    createdAt: new Date(r.created_at as string).toISOString(),
    action,
    baseAction: failed ? action.slice(0, -FAILED_SUFFIX.length) : action,
    failed,
    targetType: String(r.target_type ?? ""),
    targetId: String(r.target_id ?? ""),
    targetLabel: (label as string | undefined) ?? null,
    actorEmail: joined ?? fallback,
    actorDeleted: joined === null && fallback !== null,
    detail,
  };
}

const CURSOR = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z_\d+$/;

const trimmed = (v: string | null): string | null => {
  const s = (v ?? "").trim();
  return s.length > 0 ? s : null;
};

/**
 * 쿼리스트링을 필터로 옮긴다. 읽을 수 없는 값은 조용히 버린다 — 필터는 부가 기능이라
 * 잘못된 주소 하나로 화면 전체가 400 이 되면 안 된다.
 * ⚠️ 날짜는 `Date.parse` 로 검증한다. Postgres 는 'yesterday'·'-infinity' 를 받지만 화면은
 * 그 값을 다시 보여줄 수 없고, 관리자 라우트에서 같은 함정을 이미 밟았다(F4).
 */
export function parseAuditFilter(params: URLSearchParams): AuditFilter {
  const date = (key: string) => {
    const v = trimmed(params.get(key));
    return v && Number.isFinite(Date.parse(v)) ? v : null;
  };
  const before = trimmed(params.get("before"));
  const targetType = trimmed(params.get("targetType"));

  return {
    actor: trimmed(params.get("actor")),
    action: trimmed(params.get("action")),
    targetType: TARGET_TYPES.includes(targetType as TargetType) ? targetType : null,
    from: date("from"),
    to: date("to"),
    before: before && CURSOR.test(before) && Number.isFinite(Date.parse(before.split("_")[0])) ? before : null,
  };
}

export async function listAudit(filter: AuditFilter): Promise<AuditPage> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (v: unknown) => `$${params.push(v)}`;

  if (filter.actor) where.push(`(u.email ilike ${add(`%${filter.actor}%`)} or a.detail->>'actorEmail' ilike $${params.length})`);
  // 동작을 고르면 그 동작의 실패 행도 함께 본다 — "삭제를 시도했다" 와 "삭제됐다" 가
  // 갈라져 보이면 정작 사고를 쫓을 때 한쪽을 놓친다.
  if (filter.action) where.push(`a.action in (${add(filter.action)}, ${add(`${filter.action}${FAILED_SUFFIX}`)})`);
  if (filter.targetType) where.push(`a.target_type = ${add(filter.targetType)}`);
  if (filter.from) where.push(`a.created_at >= ${add(filter.from)}::timestamptz`);
  // 끝 날짜가 날짜만이면 그날 끝까지로 늘린다. 자정으로 끊으면 그날 하루의 기록이 통째로
  // 빠지는데, 화면에서는 "오늘까지" 를 고른 것처럼 보여 빠진 줄을 알아챌 수 없다.
  if (filter.to) where.push(`a.created_at <= ${add(/^\d{4}-\d{2}-\d{2}$/.test(filter.to) ? `${filter.to}T23:59:59.999` : filter.to)}::timestamptz`);
  // offset 이 아니라 (시각, id) 커서를 쓴다 — 보는 도중에 기록이 쌓이면 offset 은 행을 밀어
  // 같은 줄을 두 번 보여주거나 건너뛴다. id 만으로는 안 된다: Coder 에서 가져온 행은 created_at 이 과거라 id 순서와 다르다.
  if (filter.before) {
    const [ts, id] = filter.before.split("_");
    where.push(`(a.created_at, a.id) < (${add(ts)}::timestamptz, ${add(id)}::bigint)`);
  }

  const sql = `
    select a.id, a.created_at, a.action, a.target_type, a.target_id, a.detail,
           to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts,
           a.actor_user_id, u.email as actor_email
    from platform.audit_log a
    left join auth.users u on u.id = a.actor_user_id
    ${where.length > 0 ? `where ${where.join(" and ")}` : ""}
    order by a.created_at desc, a.id desc
    limit ${add(PAGE_SIZE + 1)}
  `;

  const { rows } = await getPool().query(sql, params);
  const page = rows.slice(0, PAGE_SIZE).map(toAuditRow);
  // 한 건 더 읽혔다면 다음 쪽이 있다는 뜻이다(총 개수를 세지 않는 이유 — count 는 기록이
  // 쌓일수록 비싸지는데 화면에 꼭 필요한 값이 아니다).
  return { rows: page, nextCursor: rows.length > PAGE_SIZE ? page[page.length - 1].cursor : null };
}

/** 필터의 선택 목록. 코드에 박지 않는다 — 새 동작이 생겨도 저절로 나타나야 한다. */
export async function listAuditActions(): Promise<string[]> {
  const { rows } = await getPool().query(
    `select distinct action from platform.audit_log
     where action not like '%${FAILED_SUFFIX}' order by action`,
  );
  return rows.map((r: Record<string, unknown>) => String(r.action));
}
