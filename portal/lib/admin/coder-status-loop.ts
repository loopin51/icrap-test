// 포털 계정 상태(정지·만료)를 주기적으로 Coder 계정에 맞춘다. Community 모듈이다.
//
// 왜 필요한가: coder.example.test 로 인터넷 어디서든 `coder ssh`·VS Code 접속이 된다. 만료(expires_at)는
// 아무도 버튼을 누르지 않으므로, 관리자가 사람 목록을 열 때만 맞추면(reconcileCoderStatus 의 원래 호출 지점)
// 만료된 사람의 Coder 세션·CLI 토큰이 그때까지 살아 있다. Coder 는 suspend 하면 이미 발급된 토큰도 거부한다.
//
// ⚠️ 라이브 DB 와 Coder 를 공유하는 검증 컨테이너에서는 CODER_STATUS_SYNC_ENABLED=0 으로 끈다
//    (조정 자체는 멱등이지만, 시험 중인 코드가 실제 사용자 계정을 바꾸면 안 된다).
import { listUsers } from "@/lib/admin/users";
import { reconcileCoderStatus } from "@/lib/admin/coder-sync";
import { adminCoder } from "@/lib/http";

export const CODER_STATUS_SYNC_INTERVAL_MS = 5 * 60_000;
const FIRST_RUN_DELAY_MS = 30_000;
/** 감사 기록의 actorEmail. 사람이 아니라 이 루프가 바꿨다는 표시다. */
export const SYSTEM_ACTOR = "system:coder-status-sync";

export interface CoderStatusSyncDeps {
  listUsers: typeof listUsers;
  reconcile: typeof reconcileCoderStatus;
  coder: () => Parameters<typeof reconcileCoderStatus>[0];
}

const defaultDeps: CoderStatusSyncDeps = {
  listUsers,
  reconcile: reconcileCoderStatus,
  coder: () => adminCoder().coder,
};

/** 한 번 맞춘다. 실패는 던지지 않고 결과로 돌려준다 — 루프가 죽으면 다음 주기도 없다. */
export async function runCoderStatusSync(deps: CoderStatusSyncDeps = defaultDeps): Promise<{ ok: boolean; degraded: string[] }> {
  try {
    const users = await deps.listUsers();
    const { degraded } = await deps.reconcile(deps.coder(), users, null, SYSTEM_ACTOR);
    if (degraded.length > 0) console.warn(`[coder-status] 일부를 맞추지 못함: ${degraded.join(",")}`);
    return { ok: degraded.length === 0, degraded };
  } catch (e) {
    console.error(`[coder-status] 실패: ${(e as Error).message}`);
    return { ok: false, degraded: ["portal"] };
  }
}

let started = false;

export function startCoderStatusSync(): void {
  if (started) return;
  started = true;
  if (process.env.CODER_STATUS_SYNC_ENABLED === "0") {
    console.log("[coder-status] 계정 상태 동기화 꺼짐(CODER_STATUS_SYNC_ENABLED=0)");
    return;
  }
  console.log(`[coder-status] 계정 상태 동기화 시작(${CODER_STATUS_SYNC_INTERVAL_MS / 60_000}분 주기)`);
  // 한 번에 하나만 돈다 — Coder 가 느릴 때 주기가 겹쳐 같은 사람을 두 번 바꾸지 않게.
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runCoderStatusSync();
    } finally {
      running = false;
    }
  };
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), CODER_STATUS_SYNC_INTERVAL_MS).unref?.();
  }, FIRST_RUN_DELAY_MS).unref?.();
}
