import { describe, it, expect, vi } from "vitest";
import { agentReadiness, isWaiting, waitBadgeLabel, type WorkspaceView } from "@/lib/workspaces";
import { waitReasonFromPods, attachWaitReasons, quotaBlocked, type WaitEvent } from "@/lib/workspace-wait";

const build = (status: string, agents?: Array<{ status: string; lifecycle_state?: string }>) =>
  ({ latest_build: { status, transition: "start", resources: agents ? [{ agents }] : [] } });
const view = (over: Partial<WorkspaceView>): WorkspaceView =>
  ({ id: "w", name: "vm1", ownerName: "alice", status: "running", templateName: "t", url: "u", agent: "ready", ...over });

describe("agentReadiness", () => {
  it("running 이 아니면 null", () => {
    expect(agentReadiness(build("stopped", [{ status: "connected", lifecycle_state: "ready" }]))).toBeNull();
  });
  it("연결됐고 시작 스크립트가 끝났으면(실패·시간 초과 포함) ready", () => {
    for (const l of ["ready", "start_error", "start_timeout"]) {
      expect(agentReadiness(build("running", [{ status: "connected", lifecycle_state: l }]))).toBe("ready");
    }
  });
  it("연결됐지만 시작 스크립트가 도는 중이거나 연결 중이면 starting", () => {
    expect(agentReadiness(build("running", [{ status: "connected", lifecycle_state: "starting" }]))).toBe("starting");
    expect(agentReadiness(build("running", [{ status: "connecting", lifecycle_state: "created" }]))).toBe("starting");
  });
  it("끊겼거나 연결 시간 초과면 down", () => {
    expect(agentReadiness(build("running", [{ status: "disconnected" }]))).toBe("down");
    expect(agentReadiness(build("running", [{ status: "timeout" }]))).toBe("down");
  });
  it("에이전트 정보가 없으면 null — 판단하지 않는다", () => {
    expect(agentReadiness(build("running"))).toBeNull();
  });
});

describe("isWaiting", () => {
  it("running 이면서 ready 가 아닐 때만", () => {
    expect(isWaiting(view({ agent: "starting" }))).toBe(true);
    expect(isWaiting(view({ agent: "down" }))).toBe(true);
    expect(isWaiting(view({ agent: "ready" }))).toBe(false);
    expect(isWaiting(view({ agent: null }))).toBe(false);
    expect(isWaiting(view({ status: "stopped", agent: null }))).toBe(false);
  });
});

const pending = (message: string, created = "2026-09-29T10:00:00Z") => ({
  metadata: { creationTimestamp: created },
  status: { phase: "Pending", conditions: [{ type: "PodScheduled", status: "False", reason: "Unschedulable", message }] },
});

describe("waitReasonFromPods", () => {
  it("GPU 부족 — 2026-09-29 실측 메시지", () => {
    expect(waitReasonFromPods([pending("0/4 nodes are available: 1 Insufficient nvidia.com/gpu, 3 node(s) didn't match Pod's node affinity/selector.")]).kind).toBe("no_gpu");
  });
  it("선점 진행 중(nominatedNodeName) — GPU 부족 메시지가 함께 있어도 '자리 비우는 중' 이다", () => {
    const p = pending("0/4 nodes are available: 1 Insufficient nvidia.com/gpu, 3 node(s) didn't match Pod's node affinity/selector. preemption: 0/4 nodes are available: 1 No preemption victims found for incoming pod.");
    const w = waitReasonFromPods([{ ...p, status: { ...p.status, nominatedNodeName: "worker-gpu-a" } }]);
    expect(w.kind).toBe("preempting");
    expect(w.text).toContain("우선순위가 낮은 작업");
    expect(waitBadgeLabel({ agent: "starting", wait: w })).toBe("자리 비우는 중");
  });
  it("CPU·메모리 부족", () => {
    expect(waitReasonFromPods([pending("0/4 nodes are available: 2 Insufficient cpu, 2 Insufficient memory.")]).kind).toBe("no_capacity");
  });
  it("디스크(홈·/data) 자리 부족 — 새 워크스페이스는 스케줄러가 CSI 용량으로 거르고 기다린다", () => {
    // 2026-11-30 실측 모양: 디스크가 모자란 노드 + 테인트·셀렉터로 빠진 노드가 섞인다. 관리자 문의(no_node)가 아니라 대기다.
    const w = waitReasonFromPods([pending("0/5 nodes are available: 1 node(s) did not have enough free storage, 1 node(s) had untolerated taint(s), 3 node(s) didn't match Pod's node affinity/selector. preemption: 0/5 nodes are available: 5 Preemption is not helpful for scheduling.")]);
    expect(w.kind).toBe("no_storage");
    expect(w.text).toContain("자동으로 켜집니다");
    expect(waitBadgeLabel({ agent: "starting", wait: w })).toBe("자리 대기");
  });
  it("GPU 와 디스크가 함께 모자라면 GPU 를 먼저 말한다", () => {
    expect(waitReasonFromPods([pending("0/4 nodes are available: 1 Insufficient nvidia.com/gpu, 1 node(s) did not have enough free storage, 2 node(s) didn't match Pod's node affinity/selector.")]).kind).toBe("no_gpu");
  });
  it("맞는 노드가 없음", () => {
    expect(waitReasonFromPods([pending("0/4 nodes are available: 4 node(s) didn't match Pod's node affinity/selector.")]).kind).toBe("no_node");
  });
  it("쫓겨난(Succeeded/Failed) 파드는 건너뛰고 새 파드를 본다", () => {
    const evicted = { metadata: { creationTimestamp: "2026-09-29T09:00:00Z" }, status: { phase: "Succeeded" } };
    const fresh = { metadata: { creationTimestamp: "2026-09-29T10:00:00Z" }, status: { phase: "Pending", containerStatuses: [{ state: { waiting: { reason: "ContainerCreating" } } }] } };
    expect(waitReasonFromPods([evicted, fresh]).kind).toBe("preparing");
  });
  it("이미지 받기 실패와 반복 재시작을 구분한다", () => {
    const w = (reason: string, phase = "Pending") => ({ status: { phase, containerStatuses: [{ state: { waiting: { reason } } }] } });
    expect(waitReasonFromPods([w("ImagePullBackOff")]).kind).toBe("image");
    expect(waitReasonFromPods([w("CrashLoopBackOff", "Running")]).kind).toBe("crashing");
  });
  // 리뷰 #14: 파드는 Running 인데 에이전트가 끊겼을 때 "시작하는 중" 이 재시작 안내를 가렸다.
  it("Running 파드의 에이전트가 down 이면 응답 없음 안내(재시작 권유)다", () => {
    const running = { metadata: { creationTimestamp: "2026-09-29T10:00:00Z" }, status: { phase: "Running" } };
    const r = waitReasonFromPods([running], "down");
    expect(r.kind).toBe("no_response");
    expect(r.text).toContain("정지했다가 다시 시작");
    // 에이전트가 아직 연결 중이면 그대로 "시작하는 중".
    expect(waitReasonFromPods([running], "starting").kind).toBe("starting");
    expect(waitReasonFromPods([running]).kind).toBe("starting");
  });
  it("down 이어도 파드 쪽 원인(자리 부족·이미지)이 있으면 그 이유가 우선이다", () => {
    expect(waitReasonFromPods([pending("1 Insufficient nvidia.com/gpu")], "down").kind).toBe("no_gpu");
    const pulling = { status: { phase: "Pending", containerStatuses: [{ state: { waiting: { reason: "ContainerCreating" } } }] } };
    expect(waitReasonFromPods([pulling], "down").kind).toBe("preparing");
  });
  it("살아 있는 파드가 없으면 starting(ReplicaSet 이 곧 만든다)", () => {
    expect(waitReasonFromPods([]).kind).toBe("starting");
  });
});

describe("waitBadgeLabel", () => {
  it("배지는 본문 문구와 어긋나지 않는다", () => {
    expect(waitBadgeLabel({ agent: "down", wait: { kind: "no_response", text: "" } })).toBe("응답 없음");
    expect(waitBadgeLabel({ agent: "down", wait: { kind: "preparing", text: "" } })).toBe("준비 중");
    expect(waitBadgeLabel({ agent: "down", wait: { kind: "no_gpu", text: "" } })).toBe("자리 대기");
    expect(waitBadgeLabel({ agent: "down" })).toBe("응답 없음");
    expect(waitBadgeLabel({ agent: "starting" })).toBe("준비 중");
  });
});

describe("attachWaitReasons", () => {
  it("기다리는 워크스페이스에만 파드를 읽는다(라벨 셀렉터로)", async () => {
    const reader = { getJson: vi.fn(async (_path: string): Promise<any> => ({ items: [pending("1 Insufficient nvidia.com/gpu")] })) };
    const out = await attachWaitReasons([view({ id: "a", name: "ok" }), view({ id: "b", name: "vm1", agent: "starting" })], reader);
    expect(reader.getJson).toHaveBeenCalledTimes(1);
    expect(decodeURIComponent(reader.getJson.mock.calls[0][0])).toContain("coder.owner=alice,coder.workspace=vm1");
    expect(out[1].wait?.kind).toBe("no_gpu");
    expect(out[0].wait).toBeUndefined();
  });
  it("에이전트 상태를 판정에 넘긴다 — Running 파드 + down 이면 no_response", async () => {
    const running = { metadata: { creationTimestamp: "2026-09-29T10:00:00Z" }, status: { phase: "Running" } };
    const reader = { getJson: vi.fn(async (_path: string): Promise<any> => ({ items: [running] })) };
    const out = await attachWaitReasons([view({ agent: "down" })], reader);
    expect(out[0].wait?.kind).toBe("no_response");
  });
  it("기다리는 게 없으면 k8s 를 치지 않는다", async () => {
    const reader = { getJson: vi.fn() };
    await attachWaitReasons([view({})], reader);
    expect(reader.getJson).not.toHaveBeenCalled();
  });
  it("읽기에 실패하거나 토큰이 없으면 이유 없이 그대로 돌려준다", async () => {
    const v = [view({ agent: "down" })];
    expect(await attachWaitReasons(v, { getJson: vi.fn(async (_path: string): Promise<any> => { throw new Error("401"); }) })).toEqual(v);
    expect(await attachWaitReasons(v, null)).toEqual(v);
  });
});

describe("quotaBlocked — 워크스페이스 쿼터(workloads-base) 거부", () => {
  const now = new Date("2026-10-18T10:00:00Z");
  const ev = (over: Partial<WaitEvent> = {}): WaitEvent => ({
    reason: "FailedCreate",
    message: 'Error creating: pods "cpus-alice-vm1-7d9f-abcde" is forbidden: exceeded quota: workloads-base, requested: requests.cpu=8, used: requests.cpu=70, limited: requests.cpu=73',
    involvedObject: { kind: "ReplicaSet", name: "cpus-alice-vm1-7d9f" },
    lastTimestamp: "2026-10-18T09:58:00Z",
    ...over,
  });
  it("이 워크스페이스 ReplicaSet 의 최근 쿼터 거부면 true", () => {
    expect(quotaBlocked([ev()], "alice", "vm1", now)).toBe(true);
  });
  it("다른 워크스페이스·다른 사유·오래된 이벤트는 false", () => {
    expect(quotaBlocked([ev({ involvedObject: { kind: "ReplicaSet", name: "cpus-bob-vm1-1" } })], "alice", "vm1", now)).toBe(false);
    expect(quotaBlocked([ev({ message: "Error creating: pods is forbidden: something else" })], "alice", "vm1", now)).toBe(false);
    expect(quotaBlocked([ev({ lastTimestamp: "2026-10-18T09:40:00Z" })], "alice", "vm1", now)).toBe(false);
  });
  it("이름은 대소문자를 가리지 않는다(템플릿이 lower() 로 만든다)", () => {
    expect(quotaBlocked([ev()], "Alice", "VM1", now)).toBe(true);
  });
});

describe("attachWaitReasons — 쿼터 거부", () => {
  it("살아 있는 파드가 없고 이 워크스페이스의 쿼터 거부 이벤트가 있으면 quota", async () => {
    const recent = new Date(Date.now() - 60_000).toISOString();
    const reader = { getJson: vi.fn(async (path: string): Promise<any> => path.includes("/events")
      ? { items: [{ reason: "FailedCreate", message: "Error creating: pods \"x\" is forbidden: exceeded quota: workloads-base", involvedObject: { kind: "ReplicaSet", name: "cpus-alice-vm1-abc" }, lastTimestamp: recent }] }
      : { items: [] }) };
    const out = await attachWaitReasons([view({ name: "vm1", agent: "starting" })], reader);
    expect(out[0].wait?.kind).toBe("quota");
    expect(decodeURIComponent(reader.getJson.mock.calls[1][0])).toContain("reason=FailedCreate");
  });
  it("이벤트를 못 읽어도 목록은 산다(starting 그대로)", async () => {
    const reader = { getJson: vi.fn(async (path: string): Promise<any> => { if (path.includes("/events")) throw new Error("403"); return { items: [] }; }) };
    const out = await attachWaitReasons([view({ name: "vm1", agent: "starting" })], reader);
    expect(out[0].wait?.kind).toBe("starting");
  });
  it("배지는 한도 초과", () => {
    expect(waitBadgeLabel({ agent: "starting", wait: { kind: "quota", text: "" } })).toBe("한도 초과");
  });
});
