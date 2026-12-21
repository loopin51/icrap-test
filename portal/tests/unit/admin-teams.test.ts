import { describe, it, expect, vi } from "vitest";
import { buildTeamsOverview, collectTeamsOverview, summarizeJobs } from "@/lib/admin/teams";
import type { AdminUserView } from "@/lib/admin/users";
import type { QueueView } from "@/lib/cluster/types";
import type { JobPhase, JobView } from "@/lib/jobs/types";

function user(id: string, team: string | null): AdminUserView {
  return {
    userId: id, email: `${id}@lab.local`, displayName: null, studentId: null, role: "researcher", status: "active",
    rawStatus: "active", expiresAt: null, hasCoderIdentity: true, createdAt: "2026-09-01T00:00:00.000Z",
    coderUserId: null, team,
  };
}

function job(namespace: string, phase: JobPhase): JobView {
  return {
    uid: null, namespace, name: `j-${phase}`, ownerId: null, ownerEmail: null, repo: "", ref: null, imageId: "", command: "",
    gpus: 0, vram: "any", priority: "low", createdAt: null, queuePosition: null,
    status: { phase, reason: null, failure: null, gpuClass: null, preemptions: 0, startedAt: null, finishedAt: null },
  };
}

const queue = (name: string): QueueView => ({ name, cohort: "lab", pendingWorkloads: 0, resources: [] });

describe("summarizeJobs", () => {
  it("단계를 대기·실행·완료·실패·기타로 묶는다", () => {
    const phases: JobPhase[] = ["queued", "requeued", "waiting_node", "preparing", "running", "succeeded", "failed", "unknown"];
    expect(summarizeJobs(phases.map((p) => job("team-a", p)))).toEqual({ waiting: 2, running: 3, succeeded: 1, failed: 1, other: 1 });
  });
});

describe("buildTeamsOverview", () => {
  it("구성원을 팀별로 나누고, 팀 없는 사람과 없는 팀 소속자를 따로 모은다", () => {
    const out = buildTeamsOverview({
      teams: ["team-a", "team-b"],
      users: [user("u1", "team-a"), user("u2", null), user("u3", "team-z"), user("u4", "team-b")],
      queues: [queue("team-a-cq"), queue("team-b-cq")],
      jobs: { jobs: [], degraded: [] },
    });
    expect(out.teams.map((t) => [t.name, t.members.map((m) => m.userId)])).toEqual([["team-a", ["u1"]], ["team-b", ["u4"]]]);
    expect(out.unassigned.map((u) => u.userId)).toEqual(["u2"]);
    expect(out.orphans.map((u) => u.userId)).toEqual(["u3"]);
  });

  it("팀 ns 를 `<ns>-cq` ClusterQueue 에 대응시키고, 없으면 null 이다", () => {
    const out = buildTeamsOverview({ teams: ["team-a", "team-b"], users: [], queues: [queue("team-a-cq")], jobs: null });
    expect(out.teams[0].queue?.name).toBe("team-a-cq");
    expect(out.teams[1].queue).toBeNull();
  });

  it("큐를 못 읽으면(null) 모든 팀의 queue 가 null 이다 — 0 쿼터로 뭉개지 않는다", () => {
    const out = buildTeamsOverview({ teams: ["team-a"], users: [], queues: null, jobs: { jobs: [], degraded: [] } });
    expect(out.teams[0].queue).toBeNull();
  });

  it("잡이 0개인 팀은 0 이고, 잡을 못 읽은 팀만 null 이다", () => {
    const out = buildTeamsOverview({
      teams: ["team-a", "team-b"], users: [], queues: [],
      jobs: { jobs: [job("team-a", "running")], degraded: ["team-b"] },
    });
    expect(out.teams[0].jobs).toEqual({ waiting: 0, running: 1, succeeded: 0, failed: 0, other: 0 });
    expect(out.teams[1].jobs).toBeNull();
  });

  it("잡 목록 전체를 못 읽으면 모든 팀의 jobs 가 null 이다", () => {
    const out = buildTeamsOverview({ teams: ["team-a"], users: [], queues: [], jobs: null });
    expect(out.teams[0].jobs).toBeNull();
  });
});

describe("collectTeamsOverview", () => {
  const cq = { items: [{ metadata: { name: "team-a-cq" }, spec: { cohortName: "lab", resourceGroups: [] }, status: {} }] };

  function writerFor(fail: "none" | "jobs") {
    return {
      getJson: vi.fn(async (path: string) => {
        if (path.startsWith("/api/v1/namespaces?")) return { items: [{ metadata: { name: "team-a" } }] };
        if (fail === "jobs" && path.includes("/jobs")) throw new Error("boom");
        return { items: [] };
      }),
    };
  }

  it("팀과 잡은 잡 토큰으로, ClusterQueue 는 읽기 토큰으로 읽는다", async () => {
    const writer = writerFor("none");
    const reader = { getJson: vi.fn(async (_path: string) => cq) };
    const out = await collectTeamsOverview([user("u1", "team-a")], writer as never, reader as never);
    expect(out.degraded).toEqual([]);
    expect(out.teams[0].queue?.name).toBe("team-a-cq");
    expect(reader.getJson.mock.calls.every(([p]) => p.includes("clusterqueues"))).toBe(true);
    expect(writer.getJson.mock.calls.some(([p]) => p.includes("clusterqueues"))).toBe(false);
  });

  it("읽기 토큰이 없으면 쿼터만 degraded 이고 나머지는 산다", async () => {
    const out = await collectTeamsOverview([user("u1", "team-a")], writerFor("none") as never, null);
    expect(out.degraded).toEqual(["queues"]);
    expect(out.teams[0].members).toHaveLength(1);
    expect(out.teams[0].jobs).not.toBeNull();
  });

  it("읽기 토큰이 거부되면(만료) 쿼터만 degraded 이다", async () => {
    const reader = { getJson: vi.fn(async () => { throw new Error("401"); }) };
    const out = await collectTeamsOverview([], writerFor("none") as never, reader as never);
    expect(out.degraded).toEqual(["queues"]);
  });

  it("팀 ns 의 잡을 못 읽으면 그 팀이 degraded 로 표시된다", async () => {
    const reader = { getJson: vi.fn(async (_path: string) => cq) };
    const out = await collectTeamsOverview([], writerFor("jobs") as never, reader as never);
    expect(out.degraded).toEqual(["jobs:team-a"]);
    expect(out.teams[0].jobs).toBeNull();
  });

  it("팀 목록 자체를 못 읽으면 올린다 — 호출자가 화면 전체 오류로 처리한다", async () => {
    const writer = { getJson: vi.fn(async () => { throw new Error("401"); }) };
    await expect(collectTeamsOverview([], writer as never, null)).rejects.toThrow("401");
  });
});
