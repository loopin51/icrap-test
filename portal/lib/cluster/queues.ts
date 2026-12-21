import { parseCpu, parseMemory, parseCount } from "@/lib/k8s/quantity";
import { isPrivateNode } from "@/lib/k8s/private-nodes";
import type { QueueView } from "./types";

interface RawEntry { name?: string; nominalQuota?: string; total?: string; borrowed?: string }
interface RawFlavor { name?: string; resources?: RawEntry[] }
interface RawCQ {
  metadata?: { name?: string; labels?: Record<string, string> };
  // cohortName 이 v1beta2(저장/선호 버전, Kueue 0.18.2 실측)의 필드명이다. cohort 는
  // v1beta1(지원 종료 예정) 응답에서만 온다 — 둘 다 읽어서 어느 버전을 거치든 동작하게 한다.
  spec?: { cohort?: string; cohortName?: string; resourceGroups?: Array<{ flavors?: RawFlavor[] }> };
  status?: { pendingWorkloads?: number; flavorsUsage?: RawFlavor[] };
}

// 자원 이름마다 단위가 다르다. cpu 는 코어, memory·ephemeral-storage 는 바이트, 나머지(nvidia.com/gpu 등)는 개수.
// ephemeral-storage 를 빠뜨리면 "60Gi" 가 개수 파싱에서 0 이 된다(2026-09-18 실측).
export const BYTE_RESOURCES = new Set(["memory", "ephemeral-storage"]);

function parseByName(resourceName: string, value: string | undefined): number {
  if (!value) return 0;
  if (resourceName === "cpu") return parseCpu(value);
  if (BYTE_RESOURCES.has(resourceName)) return parseMemory(value);
  return parseCount(value);
}

export function toQueueViews(raw: unknown): QueueView[] {
  // 개인 노드 큐(lab.node/private, terraform/modules/kueue/private.tf)는 포털이 다루지 않는다 — 목록에서 뺀다.
  const items = ((raw as { items?: RawCQ[] } | null)?.items ?? []).filter((cq) => !isPrivateNode(cq));

  return items.map((cq) => {
    const usage = cq.status?.flavorsUsage ?? [];
    const resources: QueueView["resources"] = [];

    for (const group of cq.spec?.resourceGroups ?? []) {
      for (const flavor of group.flavors ?? []) {
        const flavorName = flavor.name ?? "";
        const used = usage.find((u) => u.name === flavorName)?.resources ?? [];
        for (const r of flavor.resources ?? []) {
          const name = r.name ?? "";
          const u = used.find((x) => x.name === name);
          resources.push({
            flavor: flavorName,
            name,
            nominal: parseByName(name, r.nominalQuota),
            used: parseByName(name, u?.total),
            borrowed: parseByName(name, u?.borrowed),
          });
        }
      }
    }

    return {
      name: cq.metadata?.name ?? "(이름 없음)",
      cohort: cq.spec?.cohortName ?? cq.spec?.cohort ?? null,
      pendingWorkloads: cq.status?.pendingWorkloads ?? 0,
      resources,
    };
  });
}
