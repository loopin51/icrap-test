export async function registerNode(): Promise<void> {
  // 계정 정지·만료를 Coder 에 맞춘다(Community). 공개 Coder 주소로 SSH 가 되므로 등급과 무관하게 돈다.
  const { startCoderStatusSync } = await import("@/lib/admin/coder-status-loop");
  startCoderStatusSync();

  // 끝난 잡의 파드를 1시간 뒤 지워 노드 루트 디스크를 돌려준다(Community). 잡 토큰이 없으면 스스로 꺼진다.
  const { startJobPodGc } = await import("@/lib/jobs/pod-gc");
  startJobPodGc();
}
