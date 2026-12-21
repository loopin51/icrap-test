import { describe, it, expect, vi, beforeEach } from "vitest";

const recordAudit = vi.fn(async (_e: { action: string; targetId: string; detail?: Record<string, unknown> }) => {});
vi.mock("@/lib/admin/audit", () => ({ recordAudit: (e: never) => recordAudit(e) }));

import { submitJob, JobSubmitError } from "@/lib/jobs/submit";
import type { SubmitArgs } from "@/lib/jobs/submit";
import { K8sError } from "@/lib/k8s/client";
import type { JobInput } from "@/lib/jobs/types";

// 목의 postJson/deleteJson 은 vi.fn 이 구체 타입(Promise<{}>)으로 반환값을 추론해, K8sWriter 의
// 제네릭 시그니처(<T>(...): Promise<T>)와 구조적으로 맞지 않는다(제네릭 반환은 캐스트 없는 구현이
// 원천적으로 만족시킬 수 없다 — 실제 client.ts 도 `as Promise<T>` 로 캐스트한다). 호출부에서만
// 캐스트해 `a.writer.postJson.mock.calls` 등 목 타입 접근은 그대로 유지한다.
const asArgs = (a: ReturnType<typeof args>) => a as unknown as SubmitArgs;

const input: JobInput = { name: "resnet", repo: "https://x.test/r", ref: null, command: "python t.py", gpus: 1, imageId: "pytorch-2.14-cu130", vram: "any" };
const BOUND = { status: { phase: "Bound" } };
const NODES = { items: [{ metadata: { labels: { "lab.gpu/class": "rtx5080-16g" } }, spec: {}, status: { allocatable: { "nvidia.com/gpu": "2" } } }] };

function writer(pvc: unknown = BOUND) {
  return {
    getJson: vi.fn(async (_p: string) => { if (pvc instanceof Error) throw pvc; return pvc; }),
    postJson: vi.fn(async (_p: string, _b: unknown) => ({} as unknown)),
    deleteJson: vi.fn(async (_p: string) => ({} as unknown)),
    getText: vi.fn(async (_p: string) => ""),
  };
}
const reader = (nodes: unknown = NODES) => ({ getJson: vi.fn(async (_p: string) => { if (nodes instanceof Error) throw nodes; return nodes; }) });
const args = (over: Record<string, unknown> = {}) => ({
  writer: writer(), reader: reader(), input, actorUserId: "u1", actorEmail: "a@lab.local", team: "team-a",
  priority: "low" as const, maxRuntimeHours: 72, suffix: vi.fn().mockReturnValueOnce("aaaaa").mockReturnValueOnce("bbbbb"), ...over,
});

beforeEach(() => { recordAudit.mockClear(); });

describe("submitJob", () => {
  it("PVC 확인 → 요청 감사 → 생성 → 결과 감사 순서로 진행한다", async () => {
    const a = args();
    const out = await submitJob(asArgs(a));
    expect(out).toEqual({ namespace: "team-a", name: "resnet-aaaaa" });
    expect(a.writer.getJson.mock.calls[0][0]).toBe("/api/v1/namespaces/team-a/persistentvolumeclaims/shared");
    expect(a.writer.postJson.mock.calls[0][0]).toBe("/apis/batch/v1/namespaces/team-a/jobs");
    const manifest = a.writer.postJson.mock.calls[0][1] as { metadata: { labels: Record<string, string> }; spec: { template: { spec: { affinity: unknown } } } };
    expect(manifest.metadata.labels["kueue.x-k8s.io/queue-name"]).toBe("team-a-lq");
    expect(JSON.stringify(manifest.spec.template.spec.affinity)).toContain("rtx5080-16g");
    expect(recordAudit.mock.calls.map((c) => c[0].action)).toEqual(["job_submit_requested", "job_submit"]);
    expect(recordAudit.mock.calls[0][0].targetId).toBe("team-a/resnet-aaaaa");
    expect(recordAudit.mock.calls[0][0].detail).toMatchObject({ repo: input.repo, command: input.command, gpus: 1, actorEmail: "a@lab.local" });
  });

  it("공유 PVC 가 Bound 가 아니면 409 이고 아무것도 기록·생성하지 않는다", async () => {
    const a = args({ writer: writer({ status: { phase: "Pending" } }) });
    await expect(submitJob(asArgs(a))).rejects.toMatchObject({ code: "shared_volume_unavailable", status: 409 });
    expect(recordAudit).not.toHaveBeenCalled();
    expect(a.writer.postJson).not.toHaveBeenCalled();
  });

  it("공유 PVC 가 없으면(404) 409", async () => {
    await expect(submitJob(asArgs(args({ writer: writer(new K8sError(404, "not found")) })))).rejects.toMatchObject({ code: "shared_volume_unavailable" });
  });

  it("PVC 조회 401 은 그대로 올린다 — 토큰 만료를 볼륨 문제로 가리지 않는다", async () => {
    await expect(submitJob(asArgs(args({ writer: writer(new K8sError(401, "Unauthorized")) })))).rejects.toMatchObject({ name: "K8sError", status: 401 });
  });

  it("GPU 잡인데 읽기 클라이언트가 없거나 노드를 못 읽으면 503", async () => {
    await expect(submitJob(asArgs(args({ reader: null })))).rejects.toMatchObject({ code: "gpu_classes_unavailable", status: 503 });
    await expect(submitJob(asArgs(args({ reader: reader(new Error("x")) })))).rejects.toMatchObject({ code: "gpu_classes_unavailable" });
  });

  it("허용 클래스가 없으면 400 — VRAM 24g 인데 16g 노드뿐", async () => {
    await expect(submitJob(asArgs(args({ input: { ...input, vram: "24g" } })))).rejects.toMatchObject({ code: "no_gpu_class_available", status: 400 });
  });

  it("이미지가 허용 클래스에서 돌지 않으면 400 — CPU 전용 이미지로 GPU 잡", async () => {
    await expect(submitJob(asArgs(args({ input: { ...input, imageId: "python-3.12-cpu" } })))).rejects.toMatchObject({ code: "no_gpu_class_available" });
  });

  it("CPU 잡은 노드를 읽지 않는다", async () => {
    const a = args({ input: { ...input, gpus: 0, imageId: "python-3.12-cpu" }, reader: null });
    await expect(submitJob(asArgs(a))).resolves.toMatchObject({ name: "resnet-aaaaa" });
  });

  it("이름 충돌(409)이면 접미사를 새로 뽑아 한 번만 재시도한다", async () => {
    const a = args();
    a.writer.postJson.mockRejectedValueOnce(new K8sError(409, "already exists"));
    expect(await submitJob(asArgs(a))).toEqual({ namespace: "team-a", name: "resnet-bbbbb" });
    expect(a.writer.postJson).toHaveBeenCalledTimes(2);
    expect(recordAudit.mock.calls.at(-1)![0]).toMatchObject({ action: "job_submit", targetId: "team-a/resnet-bbbbb" });
  });

  it("두 번째도 충돌하면 job_rejected 로 실패하고 실패 행을 남긴다", async () => {
    const a = args();
    a.writer.postJson.mockRejectedValue(new K8sError(409, "already exists"));
    await expect(submitJob(asArgs(a))).rejects.toMatchObject({ code: "job_rejected", status: 502 });
    expect(recordAudit.mock.calls.map((c) => c[0].action)).toEqual(["job_submit_requested", "job_submit_failed"]);
  });

  it("요청 감사를 못 쓰면 만들지 않는다", async () => {
    const a = args();
    recordAudit.mockRejectedValueOnce(new Error("db down"));
    await expect(submitJob(asArgs(a))).rejects.toThrow("db down");
    expect(a.writer.postJson).not.toHaveBeenCalled();
  });

  it("생성 요청 타임아웃(504)은 job_rejected 대신 submit_unknown — 실제로 만들어졌을 수 있어 재제출하면 중복된다", async () => {
    const a = args();
    a.writer.postJson.mockRejectedValue(new K8sError(504, "timeout"));
    await expect(submitJob(asArgs(a))).rejects.toMatchObject({ code: "submit_unknown", status: 502 });
  });

  it("소켓이 끊긴 연결 오류(status 0)도 submit_unknown — 요청은 이미 나갔을 수 있어 job_rejected 로 확정하면 안 된다 (F2)", async () => {
    const a = args();
    a.writer.postJson.mockRejectedValue(new K8sError(0, "ECONNRESET"));
    await expect(submitJob(asArgs(a))).rejects.toMatchObject({ code: "submit_unknown", status: 502 });
  });

  it("웹훅 거부는 job_rejected — 우리 문구가 message 이고 k8s 원문은 upstream(로그 전용)에만 둔다", async () => {
    const a = args();
    a.writer.postJson.mockRejectedValue(new K8sError(422, "admission webhook denied"));
    const err = await submitJob(asArgs(a)).catch((e) => e);
    expect(err).toBeInstanceOf(JobSubmitError);
    expect(err).toMatchObject({ code: "job_rejected", upstream: "admission webhook denied" });
    expect(err.message).not.toContain("admission webhook denied");
    // 감사 기록은 관리자 전용 DB 행이라 원문을 그대로 남긴다.
    expect(recordAudit.mock.calls.at(-1)![0].detail).toMatchObject({ message: "admission webhook denied" });
  });

  it("submit_unknown·gpu_classes_unavailable 도 message 에 k8s 원문이 들어가지 않는다", async () => {
    const a = args();
    a.writer.postJson.mockRejectedValue(new K8sError(504, "https://10.43.0.1:443/apis/batch/v1/namespaces/team-a/jobs timeout"));
    const unknown = await submitJob(asArgs(a)).catch((e) => e);
    expect(unknown).toMatchObject({ code: "submit_unknown", upstream: expect.stringContaining("10.43.0.1") });
    expect(unknown.message).not.toContain("10.43.0.1");

    const b = args({ reader: reader(new K8sError(403, 'nodes is forbidden: User "system:serviceaccount:default:portal-reader"')) });
    const gpu = await submitJob(asArgs({ ...b, input: { ...input, gpus: 1 } })).catch((e) => e);
    expect(gpu).toMatchObject({ code: "gpu_classes_unavailable", status: 503, upstream: expect.stringContaining("portal-reader") });
    expect(gpu.message).not.toContain("portal-reader");
  });

  it("생성 401/403 은 그대로 올린다", async () => {
    const a = args();
    a.writer.postJson.mockRejectedValue(new K8sError(403, "forbidden"));
    await expect(submitJob(asArgs(a))).rejects.toBeInstanceOf(K8sError);
  });

  it("JobSubmitError 는 Error 다", () => {
    expect(new JobSubmitError("job_rejected", 502, "x")).toBeInstanceOf(Error);
  });

  it("카탈로그에 없는 이미지는 unknown_image 400 이고 job_rejected 와 구분된다", async () => {
    const a = args({ input: { ...input, imageId: "ubuntu:latest" } });
    await expect(submitJob(asArgs(a))).rejects.toMatchObject({ code: "unknown_image", status: 400 });
    // 이미지 판정은 PVC 확인 뒤, 생성 전이다 — 잡을 만들지 않는다.
    expect(a.writer.postJson).not.toHaveBeenCalled();
  });

  it("suffix 가 null 이면 이름을 그대로 쓴다 — API 재시도가 중복 제출이 되지 않게", async () => {
    const a = args({ suffix: null, input: { ...input, name: "nightly" } });
    const out = await submitJob(asArgs(a));
    expect(out.name).toBe("nightly");
  });

  it("화면 경로는 접미사를 계속 붙인다", async () => {
    const a = args({ input: { ...input, name: "nightly" } });
    const out = await submitJob(asArgs(a));
    expect(out.name).toBe("nightly-aaaaa");
  });

  it("suffix 가 null 인데 이름이 이미 있으면 재시도하지 않고 job_exists 로 올린다", async () => {
    const a = args({ suffix: null });
    a.writer.postJson.mockRejectedValue(new K8sError(409, "already exists"));
    await expect(submitJob(asArgs(a))).rejects.toMatchObject({ code: "job_exists", status: 409 });
    // 재시도하면 같은 이름이라 영원히 409 다 — 시도 자체를 한 번으로 끝낸다.
    expect(a.writer.postJson).toHaveBeenCalledTimes(1);
  });

  it("auditExtra 를 감사 detail 에 덧붙인다 — API 호출을 화면과 구분하기 위해", async () => {
    const a = args({ suffix: null, auditExtra: { via: "api", tokenId: "t1", tokenName: "ci" } });
    await submitJob(asArgs(a));
    const requested = recordAudit.mock.calls.find((c) => c[0].action === "job_submit_requested")!;
    expect(requested[0].detail).toMatchObject({ via: "api", tokenId: "t1", tokenName: "ci" });
    // 기존 필드를 덮지 않는다.
    expect(requested[0].detail!.actorEmail).toBeDefined();
  });
});
