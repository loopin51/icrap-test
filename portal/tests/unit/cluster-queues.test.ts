import { describe, it, expect } from "vitest";
import { toQueueViews } from "@/lib/cluster/queues";

const raw = {
  items: [{
    metadata: { name: "team-a-cq" },
    spec: {
      cohort: "lab",
      resourceGroups: [{ flavors: [{ name: "cpu-default", resources: [{ name: "cpu", nominalQuota: "10" }, { name: "memory", nominalQuota: "32Gi" }] }] }],
    },
    status: {
      pendingWorkloads: 2,
      flavorsUsage: [{ name: "cpu-default", resources: [{ name: "cpu", total: "6", borrowed: "1" }, { name: "memory", total: "8Gi" }] }],
    },
  }],
};

describe("toQueueViews", () => {
  it("기준량·사용량·차용량을 짝지어 준다", () => {
    const [q] = toQueueViews(raw);
    expect(q).toMatchObject({ name: "team-a-cq", cohort: "lab", pendingWorkloads: 2 });
    expect(q.resources).toContainEqual({ flavor: "cpu-default", name: "cpu", nominal: 10, used: 6, borrowed: 1 });
    expect(q.resources).toContainEqual({ flavor: "cpu-default", name: "memory", nominal: 32 * 1024 ** 3, used: 8 * 1024 ** 3, borrowed: 0 });
  });

  it("status 가 아직 없으면 사용량 0 으로 둔다 — CQ 가 갓 만들어진 경우", () => {
    const fresh = { items: [{ metadata: { name: "new-cq" }, spec: { resourceGroups: [{ flavors: [{ name: "f", resources: [{ name: "cpu", nominalQuota: "4" }] }] }] } }] };
    const [q] = toQueueViews(fresh);
    expect(q.pendingWorkloads).toBe(0);
    expect(q.cohort).toBeNull();
    expect(q.resources[0]).toEqual({ flavor: "f", name: "cpu", nominal: 4, used: 0, borrowed: 0 });
  });

  it("빈 목록은 빈 배열", () => {
    expect(toQueueViews({ items: [] })).toEqual([]);
    expect(toQueueViews(null)).toEqual([]);
  });

  it("v1beta2: spec.cohortName 을 읽는다 — 저장/선호 버전(Kueue 0.18.2 실측)의 필드명이 이거다", () => {
    const v1beta2 = { items: [{ metadata: { name: "team-a-cq" }, spec: { cohortName: "lab", resourceGroups: [] }, status: { pendingWorkloads: 0, flavorsUsage: [] } }] };
    const [q] = toQueueViews(v1beta2);
    expect(q.cohort).toBe("lab");
  });

  it("v1beta1: 레거시 spec.cohort 도 계속 읽는다", () => {
    const v1beta1 = { items: [{ metadata: { name: "team-a-cq" }, spec: { cohort: "lab", resourceGroups: [] }, status: { pendingWorkloads: 0, flavorsUsage: [] } }] };
    const [q] = toQueueViews(v1beta1);
    expect(q.cohort).toBe("lab");
  });

  // parseByName 의 default 분기(parseCount)를 검증한다. 라이브 ClusterQueue 는 이미
  // nvidia.com/gpu 자원 그룹을 갖고 있어 렌더마다 이 분기를 탄다.
  //
  // ⚠️ 단위 없는 정수("4")로는 이 분기를 검증할 수 없다 — parseCpu("4")·parseMemory("4")·
  //    parseCount("4") 가 전부 4 를 돌려주므로, 분기가 cpu/memory 파서로 잘못 연결돼 있어도
  //    테스트가 통과한다. 실제로 그런 테스트가 있었고 아무것도 지키지 못했다.
  //    그래서 아래 두 개는 **접미사가 붙은 탐침값**을 쓴다. 현실적인 GPU 쿼터 값은 아니지만,
  //    파서마다 결과가 갈리는 유일한 입력이라 라우팅이 틀어지면 반드시 실패한다.
  function gpuQuota(nominalQuota: string) {
    return {
      items: [{
        metadata: { name: "gpu-cq" },
        spec: { cohort: "lab", resourceGroups: [{ flavors: [{ name: "mig-24g", resources: [{ name: "nvidia.com/gpu", nominalQuota }] }] }] },
      }],
    };
  }

  it("nvidia.com/gpu 의 현실적인 정수 쿼터를 개수 그대로 읽는다", () => {
    const raw = {
      items: [{
        metadata: { name: "gpu-cq" },
        spec: { cohort: "lab", resourceGroups: [{ flavors: [{ name: "mig-24g", resources: [{ name: "nvidia.com/gpu", nominalQuota: "4" }] }] }] },
        status: { pendingWorkloads: 0, flavorsUsage: [{ name: "mig-24g", resources: [{ name: "nvidia.com/gpu", total: "1", borrowed: "0" }] }] },
      }],
    };
    const [q] = toQueueViews(raw);
    expect(q.resources[0]).toEqual({ flavor: "mig-24g", name: "nvidia.com/gpu", nominal: 4, used: 1, borrowed: 0 });
  });

  it("탐침: parseCpu 로 잘못 연결되면 실패한다 — 밀리 접미사는 parseCount 가 못 읽어 0 이어야 한다", () => {
    // parseCpu("500m") = 0.5, parseCount("500m") = 0. 값이 0.5 로 나오면 라우팅이 틀어진 것이다.
    expect(toQueueViews(gpuQuota("500m"))[0].resources[0].nominal).toBe(0);
  });

  it("탐침: parseMemory 로 잘못 연결되면 실패한다 — 2진 접미사도 parseCount 가 못 읽어 0 이어야 한다", () => {
    // parseMemory("2Gi") = 2147483648, parseCount("2Gi") = 0. 값이 커지면 라우팅이 틀어진 것이다.
    expect(toQueueViews(gpuQuota("2Gi"))[0].resources[0].nominal).toBe(0);
  });

  it("ephemeral-storage 는 바이트로 읽는다 — 60Gi 가 개수 파싱으로 0 이 되던 결함(2026-09-18 실측)", () => {
    const raw = {
      items: [{
        metadata: { name: "team-a-cq" },
        spec: { cohortName: "lab", resourceGroups: [{ flavors: [{ name: "cpu-default", resources: [{ name: "ephemeral-storage", nominalQuota: "60Gi" }] }] }] },
        status: { flavorsUsage: [{ name: "cpu-default", resources: [{ name: "ephemeral-storage", total: "20Gi", borrowed: "0" }] }] },
      }],
    };
    expect(toQueueViews(raw)[0].resources[0]).toEqual({ flavor: "cpu-default", name: "ephemeral-storage", nominal: 60 * 1024 ** 3, used: 20 * 1024 ** 3, borrowed: 0 });
  });
});
