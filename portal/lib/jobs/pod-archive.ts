// 끝난 잡의 마지막 파드 기록(0019). 파드 정리 루프(pod-gc.ts)가 파드를 지우기 전에 쓰고, 상태 판정(list.ts)과
// 로그 조회(actions.ts)가 파드가 없을 때 읽는다. 잡 상태의 원천은 여전히 Job 조건이다 — 여기에는 지워진 파드가 말하던
// 끝난 사실(컨테이너 종료 코드·OOMKilled·퇴출 대조용 이름과 uid)과 로그 꼬리만 둔다.
import { getPool } from "@/lib/db";
import { JOB_TTL_SECONDS } from "./manifest";
import type { LogContainer, RawPod } from "./types";

/** notStarted = 그 컨테이너가 시작하지 못했다(로그 400). 화면은 살아 있는 파드와 같은 container_not_started 를 보인다. */
export interface ArchivedLog { lines: string[]; truncated: boolean; notStarted?: boolean }
export type ArchivedLogs = Partial<Record<LogContainer, ArchivedLog | null>>;

export interface PodArchive {
  jobUid: string;
  namespace: string;
  jobName: string;
  pod: RawPod;
  logs: ArchivedLogs;
}

/** 판정과 퇴출 대조에 쓰는 필드만 남긴다(spec·env 는 옮기지 않는다 — 연구원 입력과 이미지 정보가 DB 로 새지 않게). */
export function trimPod(pod: RawPod): RawPod {
  const m = pod.metadata ?? {};
  const s = pod.status ?? {};
  return {
    metadata: { name: m.name, uid: m.uid, creationTimestamp: m.creationTimestamp },
    status: {
      phase: s.phase,
      initContainerStatuses: s.initContainerStatuses?.map((c) => ({ name: c.name, state: c.state })),
      containerStatuses: s.containerStatuses?.map((c) => ({ name: c.name, state: c.state })),
    },
  };
}

// Postgres jsonb 는 \u0000 을 받지 않는다("unsupported Unicode escape sequence"). 바이너리를 찍은 로그 한 줄 때문에 보관이
// 영원히 실패하지 않도록 문자열에서 NUL 을 뺀다.
const noNul = (_k: string, v: unknown) => (typeof v === "string" ? v.replace(/\u0000/g, "") : v);

export async function saveArchive(a: PodArchive): Promise<void> {
  // 이미 있으면 그대로 둔다 — 첫 보관이 파드가 살아 있을 때의 기록이다.
  await getPool().query(
    `insert into platform.job_pod_archive (job_uid, namespace, job_name, pod, logs)
     values ($1, $2, $3, $4, $5) on conflict (job_uid) do nothing`,
    [a.jobUid, a.namespace, a.jobName, JSON.stringify(trimPod(a.pod), noNul), JSON.stringify(a.logs, noNul)],
  );
}

export async function hasArchive(jobUid: string): Promise<boolean> {
  const { rows } = await getPool().query(`select 1 from platform.job_pod_archive where job_uid = $1`, [jobUid]);
  return rows.length > 0;
}

/**
 * uid 별 보관된 파드. 못 읽으면 null 이다 — 호출자는 "보관본 없음" 과 구분해 예전처럼(파드 없이) 판정한다.
 * 목록은 5초마다 폴링되므로 파드가 없는 끝난 잡이 있을 때만 부른다.
 */
export async function loadArchivedPods(jobUids: string[]): Promise<Map<string, RawPod> | null> {
  if (jobUids.length === 0) return new Map();
  try {
    const { rows } = await getPool().query<{ job_uid: string; pod: RawPod }>(
      `select job_uid, pod from platform.job_pod_archive where job_uid = any($1::text[])`,
      [jobUids],
    );
    return new Map(rows.map((r) => [r.job_uid, r.pod]));
  } catch (e) {
    console.warn(`[jobs] 보관된 파드 기록을 읽지 못했습니다: ${(e as Error).message}`);
    return null;
  }
}

/**
 * 한 컨테이너의 보관된 로그. found = 그 잡의 보관본이 있다, present = 그 파드에 이 컨테이너가 있었다(2026-10-11 전 잡에는
 * uv-install 이 없다), log = null 이면 보관할 때 읽지 못했다. 컨테이너 하나만 꺼낸다(보관본 전체는 몇 MiB 일 수 있다).
 */
export async function loadArchivedLog(
  jobUid: string, container: LogContainer,
): Promise<{ found: boolean; present: boolean; log: ArchivedLog | null }> {
  const { rows } = await getPool().query<{ log: ArchivedLog | null; present: boolean }>(
    `select logs -> $2::text as log, logs ? $2::text as present from platform.job_pod_archive where job_uid = $1`,
    [jobUid, container],
  );
  if (rows.length === 0) return { found: false, present: false, log: null };
  return { found: true, present: rows[0].present, log: rows[0].log };
}

// Job 은 TTL(7일) 뒤 사라진다. 하루를 더 두어 TTL 직전에 끝난 잡의 화면이 보관본을 잃지 않게 한다.
export const ARCHIVE_RETENTION_MS = JOB_TTL_SECONDS * 1000 + 24 * 3600_000;

export async function pruneArchive(now: Date = new Date()): Promise<number> {
  const { rowCount } = await getPool().query(
    `delete from platform.job_pod_archive where archived_at < $1`,
    [new Date(now.getTime() - ARCHIVE_RETENTION_MS)],
  );
  return rowCount ?? 0;
}
