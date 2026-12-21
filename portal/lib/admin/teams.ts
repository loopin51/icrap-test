import type { AdminUserView } from "@/lib/admin/users";
import { QUEUES } from "@/lib/cluster/collect";
import { toQueueViews } from "@/lib/cluster/queues";
import type { QueueView } from "@/lib/cluster/types";
import { listJobs } from "@/lib/jobs/list";
import { listTeamNamespaces, type K8sReader } from "@/lib/jobs/namespaces";
import type { JobListResult, JobPhase, JobView } from "@/lib/jobs/types";

// 관리자 팀 화면(/admin/teams). 팀을 만들거나 지우지 않는다 — 팀의 원천은 Terraform 이
// 붙이는 네임스페이스 라벨이고(lib/jobs/namespaces.ts), 여기서는 그것을 사람·쿼터·잡과 묶어 보여줄 뿐이다.

export interface TeamJobCounts { waiting: number; running: number; succeeded: number; failed: number; other: number }

export interface TeamView {
  name: string;
  members: AdminUserView[];
  /** null = 쿼터를 읽지 못했거나 대응하는 ClusterQueue 가 없다. 0 쿼터와 구분한다. */
  queue: QueueView | null;
  /** null = 이 팀의 잡을 읽지 못했다. 잡이 없는 팀은 전부 0 이다. */
  jobs: TeamJobCounts | null;
}

export interface TeamsOverview {
  teams: TeamView[];
  /** 팀이 없는 사람 — 카드의 '추가' 후보. 다른 팀 소속자는 넣지 않는다(추가가 조용히 이동이 되지 않게). */
  unassigned: AdminUserView[];
  /** DB 에는 팀이 있는데 그 네임스페이스가 없는 사람. 잡을 낼 수 없으니 드러내야 한다. */
  orphans: AdminUserView[];
  degraded: string[];
}

const BUCKET: Record<JobPhase, keyof TeamJobCounts> = {
  queued: "waiting", requeued: "waiting",
  waiting_node: "running", preparing: "running", running: "running",
  succeeded: "succeeded", failed: "failed", unknown: "other",
};

export function summarizeJobs(jobs: JobView[]): TeamJobCounts {
  const out: TeamJobCounts = { waiting: 0, running: 0, succeeded: 0, failed: 0, other: 0 };
  for (const j of jobs) out[BUCKET[j.status.phase]] += 1;
  return out;
}

// 큐 이름 규약: 팀 ns `team-a` → ClusterQueue `team-a-cq`(terraform/modules/kueue/config.tf).
// LocalQueue 쪽 `-lq` 규약은 lib/jobs/submit.ts 가 이미 같은 방식으로 쓴다.
const cqName = (team: string) => `${team}-cq`;

export function buildTeamsOverview(input: {
  teams: string[];
  users: AdminUserView[];
  queues: QueueView[] | null;
  jobs: JobListResult | null;
}): TeamsOverview {
  const known = new Set(input.teams);
  const teams = input.teams.map((name): TeamView => {
    const failed = input.jobs === null || input.jobs.degraded.includes(name);
    return {
      name,
      members: input.users.filter((u) => u.team === name),
      queue: input.queues?.find((q) => q.name === cqName(name)) ?? null,
      jobs: failed ? null : summarizeJobs(input.jobs!.jobs.filter((j) => j.namespace === name)),
    };
  });
  return {
    teams,
    unassigned: input.users.filter((u) => u.team === null),
    orphans: input.users.filter((u) => u.team !== null && !known.has(u.team)),
    degraded: [],
  };
}

/**
 * 팀 목록과 잡은 잡 토큰(writer)으로 읽는다 — portal-reader 가 2026-12-03 에 먼저 만료돼도
 * 구성원 관리가 죽으면 안 된다(F2). ClusterQueue 는 portal-jobs 에 권한이 없어 읽기 토큰으로만
 * 읽고, 실패하면 쿼터 칸만 비운다. 팀 목록 실패는 올린다 — 그게 없으면 이 화면이 성립하지 않는다.
 */
export async function collectTeamsOverview(
  users: AdminUserView[],
  writer: K8sReader,
  reader: K8sReader | null,
): Promise<TeamsOverview> {
  const teams = await listTeamNamespaces(writer);
  const degraded: string[] = [];

  const [jobs, queues] = await Promise.all([
    listJobs(writer, teams, null).catch(() => null),
    reader ? reader.getJson<unknown>(QUEUES).then(toQueueViews).catch(() => null) : Promise.resolve(null),
  ]);

  if (queues === null) degraded.push("queues");
  if (jobs === null) degraded.push("jobs");
  else degraded.push(...jobs.degraded.map((ns) => `jobs:${ns}`));

  return { ...buildTeamsOverview({ teams, users, queues, jobs }), degraded };
}
