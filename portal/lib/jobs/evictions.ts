import type { K8sReader } from "./namespaces";
import { EPHEMERAL_STORAGE } from "./profiles";
import type { RawEvent, RawPod } from "./types";

/**
 * 퇴출(Evicted)로 끝난 파드가 "완료" 로 보이는 문제를 잡는다.
 *
 * k8s 1.36 에서 임시 저장 공간 한도 초과 등으로 퇴출된 파드의 프로세스가 SIGTERM 에 코드 0 으로 끝나면
 * 파드는 `phase: Succeeded`·`reason` 없음·컨테이너 `Completed`(종료 코드 0)로 남아 정상 완료와 **똑같다**.
 * Job 도 Complete 가 된다. 구분할 수 있는 신호는 그 파드의 core/v1 Event(`reason: Evicted`)뿐이다.
 * (SIGTERM 핸들러가 없는 평범한 `python train.py` 는 137 로 죽어 이미 `exit` 로 분류된다 — 이 모듈은 체크포인트를
 *
 * ⚠️ 보관 기간 결합: 이벤트는 kube-apiserver `--event-ttl=168h`(7일, bootstrap-server.sh)만큼 남고, Job 은
 *    `ttlSecondsAfterFinished`(JOB_TTL_SECONDS, manifest.ts)=7일 뒤 사라진다. 둘이 같아야 "잡이 보이는 동안은 퇴출도
 *    보인다" 가 성립한다. 어느 한쪽을 바꾸면(특히 이벤트 TTL 을 줄이면) 이 감지가 **조용히** 끊겨 퇴출된 잡이 다시
 *    완료로 보인다 — 에러도 경고도 나지 않는다.
 */

// 파드 이름은 라벨이 아니라 involvedObject 로 이벤트에 걸린다. 한 번의 목록 호출로 팀 ns 의 퇴출 이벤트를 전부 받는다.
const EVICTED_EVENTS = "fieldSelector=" + encodeURIComponent("involvedObject.kind=Pod,reason=Evicted");

/**
 * 팀 ns 의 퇴출 이벤트를 **한 번의 호출**로 읽는다(잡마다 부르지 않는다).
 * 못 읽으면(403 — Terraform 적용 전, 네트워크 등) `null` 이다. 호출자는 그때 예전 판정으로 돌아가야 하고,
 * 목록 전체를 실패시키면 안 된다 — 빈 배열(퇴출 없음)과 null(모름)을 뭉개지 않는다.
 */
export async function fetchEvictionEvents(client: K8sReader, ns: string): Promise<RawEvent[] | null> {
  try {
    const r = await client.getJson<{ items?: RawEvent[] }>(`/api/v1/namespaces/${ns}/events?${EVICTED_EVENTS}`);
    return (r.items ?? []).filter((e) => e.reason === "Evicted" && e.involvedObject?.kind === "Pod");
  } catch (e) {
    // 원문은 로그에만 남긴다. 토큰·URL 은 K8sError 메시지에 들어가지 않는다.
    console.warn(`[jobs] ${ns} 퇴출 이벤트를 읽지 못해 완료 판정이 퇴출을 구분하지 못합니다:`, (e as Error)?.message ?? e);
    return null;
  }
}

/**
 * 그 파드에 걸린 퇴출 이벤트를 찾는다. uid 가 양쪽에 있으면 uid 로(같은 이름의 새 파드를 오인하지 않는다),
 * 없으면 이름으로 맞춘다.
 */
export function findEviction(pod: RawPod | null, events: RawEvent[] | null | undefined): RawEvent | null {
  if (!pod || !events?.length) return null;
  const name = pod.metadata?.name;
  const uid = pod.metadata?.uid;
  return (
    events.find((e) => {
      if (e.reason !== "Evicted" || e.involvedObject?.kind !== "Pod") return false;
      if (uid && e.involvedObject.uid) return e.involvedObject.uid === uid;
      return !!name && e.involvedObject.name === name;
    }) ?? null
  );
}

/** 연구원에게 보여 줄 설명. 이벤트 메시지를 그대로 포함한다. */
export function evictionReason(ev: RawEvent): string {
  const msg = (ev.message ?? "").trim();
  const storage = /ephemeral/i.test(msg);
  const cause = storage
    ? `임시 저장 공간(/workspace, 잡당 최대 ${EPHEMERAL_STORAGE.replace("Gi", "GiB")}) 한도를 넘어 파드가 퇴출(Evicted)되었습니다.`
    : "노드에서 파드가 퇴출(Evicted)되었습니다.";
  return `${cause} 코드가 종료 신호를 받고 코드 0 으로 끝나 '완료' 로 보였지만 실제로는 중간에 중단된 것입니다.${msg ? ` (${msg})` : ""}`;
}
