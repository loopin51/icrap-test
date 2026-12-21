export interface K8sReader { getJson<T>(path: string): Promise<T> }

// 팀 목록의 원천은 이 라벨이다(terraform/modules/kueue 가 붙인다). DB 에 팀 목록을 따로
// 두지 않는다 — 팀을 추가할 때 두 곳을 맞춰야 하는 순간 한쪽이 틀린다.
const TEAM_NAMESPACES = `/api/v1/namespaces?labelSelector=${encodeURIComponent("lab.namespace/purpose=batch-team")}`;

export async function listTeamNamespaces(reader: K8sReader): Promise<string[]> {
  const raw = await reader.getJson<{ items?: Array<{ metadata?: { name?: string } }> }>(TEAM_NAMESPACES);
  return (raw.items ?? []).map((n) => n.metadata?.name ?? "").filter(Boolean).sort();
}

// 잡을 읽는 곳(목록·취소·로그·알림·제출 전 확인)은 팀 ns 와 관리자 ns 를 함께 본다. 팀 배정은 listTeamNamespaces 만 쓴다
// — 관리자 ns 가 배정 후보에 나타나면 연구원을 거기 넣을 수 있게 된다.
const JOB_NAMESPACES = `/api/v1/namespaces?labelSelector=${encodeURIComponent("lab.namespace/purpose in (batch-team,batch-admin)")}`;

export async function listJobNamespaces(reader: K8sReader): Promise<string[]> {
  const raw = await reader.getJson<{ items?: Array<{ metadata?: { name?: string } }> }>(JOB_NAMESPACES);
  return (raw.items ?? []).map((n) => n.metadata?.name ?? "").filter(Boolean).sort();
}
