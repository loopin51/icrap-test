import { describe, it, expect, vi } from "vitest";
import { PENDING_PATH, fetchQueuePositions } from "@/lib/jobs/queue-position";

// 2026-09-18 라이브 실측 응답(team-a 에서 쿼터가 차 3번째 잡이 대기할 때 받은 것).
// 필드 이름을 문서가 아니라 실물에서 가져온다 — position 은 **0부터** 센다.
const LIVE = {
  kind: "PendingWorkloadsSummary",
  apiVersion: "visibility.kueue.x-k8s.io/v1beta2",
  metadata: {},
  items: [
    {
      metadata: {
        name: "job-q3-36c6e-fa23a",
        namespace: "team-a",
        creationTimestamp: "2026-09-18T06:44:03Z",
        ownerReferences: [
          { apiVersion: "batch/v1", kind: "Job", name: "q3-36c6e", uid: "20492506-9ff9-4cc9-b590-7a32c93ade05" },
        ],
      },
      priority: 100,
      localQueueName: "team-a-lq",
      positionInClusterQueue: 0,
      positionInLocalQueue: 0,
    },
  ],
};

describe("PENDING_PATH", () => {
  it("팀 ns 의 LocalQueue 대기 목록 경로를 만든다 — 큐 이름 규약은 `<ns>-lq` 다", () => {
    expect(PENDING_PATH("team-a")).toBe(
      "/apis/visibility.kueue.x-k8s.io/v1beta2/namespaces/team-a/localqueues/team-a-lq/pendingworkloads",
    );
  });
});

describe("fetchQueuePositions", () => {
  it("Job uid 로 순번을 짝지어 준다(0부터 세는 값을 그대로 담는다)", async () => {
    const getJson = vi.fn(async () => LIVE);
    const out = await fetchQueuePositions({ getJson: getJson as never }, ["team-a"]);
    expect(out).not.toBeNull();
    expect(out!.get("20492506-9ff9-4cc9-b590-7a32c93ade05")).toEqual({ position: 0, pending: 1 });
  });

  it("여러 팀을 합치고, 팀마다 대기 총수를 따로 센다", async () => {
    const second = {
      items: [
        { metadata: { ownerReferences: [{ kind: "Job", name: "b1", uid: "uid-b1" }] }, positionInLocalQueue: 0 },
        { metadata: { ownerReferences: [{ kind: "Job", name: "b2", uid: "uid-b2" }] }, positionInLocalQueue: 1 },
      ],
    };
    const getJson = vi.fn(async (path: string) => (path.includes("team-a") ? LIVE : second));
    const out = await fetchQueuePositions({ getJson: getJson as never }, ["team-a", "team-b"]);
    expect(out!.get("20492506-9ff9-4cc9-b590-7a32c93ade05")).toEqual({ position: 0, pending: 1 });
    expect(out!.get("uid-b2")).toEqual({ position: 1, pending: 2 });
  });

  it("Job 이 아닌 소유자(또는 소유자 없음)는 건너뛴다", async () => {
    const odd = {
      items: [
        { metadata: { ownerReferences: [{ kind: "RayJob", name: "r1", uid: "uid-ray" }] }, positionInLocalQueue: 0 },
        { metadata: {}, positionInLocalQueue: 1 },
      ],
    };
    const out = await fetchQueuePositions({ getJson: vi.fn(async () => odd) as never }, ["team-a"]);
    expect(out!.size).toBe(0);
  });

  it("권한·연결 실패는 null 이다 — 0 이나 빈 Map 으로 뭉개면 '대기 없음' 으로 읽힌다", async () => {
    const getJson = vi.fn(async () => { throw new Error("403"); });
    expect(await fetchQueuePositions({ getJson: getJson as never }, ["team-a"])).toBeNull();
  });

  it("한 팀만 실패하면 읽은 팀의 순번은 살린다", async () => {
    const getJson = vi.fn(async (path: string) => {
      if (path.includes("team-b")) throw new Error("boom");
      return LIVE;
    });
    const out = await fetchQueuePositions({ getJson: getJson as never }, ["team-a", "team-b"]);
    expect(out!.get("20492506-9ff9-4cc9-b590-7a32c93ade05")?.position).toBe(0);
    expect(out!.get("uid-b1")).toBeUndefined();
  });

  it("positionInLocalQueue 가 없으면 그 항목은 담지 않는다 — 순번을 추측하지 않는다", async () => {
    const noPos = { items: [{ metadata: { ownerReferences: [{ kind: "Job", name: "x", uid: "uid-x" }] } }] };
    const out = await fetchQueuePositions({ getJson: vi.fn(async () => noPos) as never }, ["team-a"]);
    expect(out!.size).toBe(0);
  });
});
