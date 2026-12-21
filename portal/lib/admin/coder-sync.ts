import type { EffectiveStatus } from "@/lib/admin/profiles";
import type { CoderUserSummary, CoderAdminClient } from "@/lib/coder/admin-client";
import { recordAudit } from "@/lib/admin/audit";
import type { AdminUserView } from "@/lib/admin/users";

/**
 * 포털 기준 상태를 Coder 계정 상태로 옮긴다.
 * active 가 아닌 모든 값은 suspended 다 — 아직 승인되지 않은 pending 도 들어오면 안 된다.
 */
export function desiredCoderStatus(s: EffectiveStatus): "active" | "suspended" {
  return s === "active" ? "active" : "suspended";
}

export interface SyncTarget {
  userId: string;
  email: string;
  coderUserId: string | null;
  status: EffectiveStatus;
}

export interface SyncAction {
  userId: string;
  email: string;
  coderUserId: string;
  to: "active" | "suspended";
}

export interface PlanCoderSyncResult {
  actions: SyncAction[];
  // coderUserId 는 있는데 Coder 목록(listAllUsers, limit=200)에서 찾지 못한 대상.
  // 지워진 계정일 수도 있고, 200 명을 넘겨 페이지 밖으로 밀려난 것일 수도 있다 —
  // 이번 범위에서는 원인을 가리지 않고, 그 존재만 호출자에게 넘긴다.
  missing: SyncTarget[];
}

/**
 * 불일치가 있는 사용자만 골라낸다. 무조건 호출하면 관리자가 화면을 열 때마다 사용자 수만큼
 * Coder 쓰기가 나간다 — 평상시 결과는 빈 배열이어야 한다.
 *
 * ⚠️ Coder 에는 active/suspended 말고 dormant 도 있다. "suspended 가 아니면 살아 있다" 로
 * 판정하면 dormant 계정을 정지시키지 못한다. 양쪽 모두 **원하는 값과 같은지**로만 본다.
 *
 * ⚠️ 목록에 없는 coderUserId 를 조용히 건너뛰면 안 된다(2026-09-14 리뷰 F1). listAllUsers 는
 * limit=200 이라 사용자가 그보다 많아지면 201번째부터 아무 표시 없이 정지가 안 걸린다 —
 * `missing` 으로 호출자에게 드러낸다. 이 함수는 순수 판정만 하고, degraded 표시·감사 기록은
 * 호출자(reconcileCoderStatus 등) 몫이다.
 */
export function planCoderSync(targets: SyncTarget[], coderUsers: CoderUserSummary[]): PlanCoderSyncResult {
  const actual = new Map(coderUsers.map((u) => [u.id, u.status]));
  const actions: SyncAction[] = [];
  const missing: SyncTarget[] = [];
  for (const t of targets) {
    // 첫 로그인 전이라 Coder 계정이 없는 것은 정상이다 — missing 이 아니다.
    if (t.coderUserId === null) continue;
    const now = actual.get(t.coderUserId);
    if (now === undefined) { missing.push(t); continue; }
    const want = desiredCoderStatus(t.status);
    if (now !== want) actions.push({ userId: t.userId, email: t.email, coderUserId: t.coderUserId, to: want });
  }
  return { actions, missing };
}

export interface SyncOutcome {
  applied: number;
  failed: Array<{ coderUserId: string; message: string }>;
}

/**
 * 계획을 실행한다. 판정과 분리한 이유는 판정이 단위 테스트로 완전히 덮이기 때문이다 —
 * 여기 남는 것은 Coder 호출과 기록뿐이다.
 *
 * ⚠️ 한 사람이 실패해도 멈추지 않는다. 멈추면 목록 앞쪽의 실패가 뒤쪽 전부를 막는다.
 * ⚠️ origin 을 동작 이름에 싣는다. 조정은 관리자가 버튼을 누르지 않았는데 일어나는
 * 변경이라, 구분이 없으면 나중에 "왜 이 사람 Coder 계정이 꺼져 있지" 를 설명할 수 없다.
 */
export async function applyCoderSync(
  coder: Pick<CoderAdminClient, "suspendUser" | "activateUser">,
  actions: SyncAction[],
  origin: "propagated" | "reconciled",
  actorUserId: string | null,
  actorEmail: string,
): Promise<SyncOutcome> {
  const out: SyncOutcome = { applied: 0, failed: [] };
  for (const a of actions) {
    try {
      // 기록을 먼저 쓴다(lib/admin/audit.ts 의 방침). 여기서는 withAudit 을 쓰지 않는다 —
      // 실패해도 던지지 않고 다음 사람으로 넘어가야 하기 때문이다.
      await recordAudit({
        actorUserId,
        action: `coder_status_${origin}`,
        targetType: "user",
        targetId: a.userId,
        detail: { to: a.to, coderUserId: a.coderUserId, email: a.email, actorEmail },
      });
      if (a.to === "suspended") await coder.suspendUser(a.coderUserId);
      else await coder.activateUser(a.coderUserId);
      out.applied += 1;
    } catch (e) {
      const message = (e as Error).message;
      out.failed.push({ coderUserId: a.coderUserId, message });
      await recordAudit({
        actorUserId,
        action: `coder_status_${origin}_failed`,
        targetType: "user",
        targetId: a.userId,
        detail: { to: a.to, coderUserId: a.coderUserId, email: a.email, actorEmail, message },
      }).catch(() => {});
    }
  }
  return out;
}

/**
 * 포털과 Coder 의 계정 상태를 맞춘다. 관리자가 사람 목록을 볼 때와, 5분마다 도는
 * lib/admin/coder-status-loop.ts 가 부른다(그때 actorUserId 는 null).
 *
 * 왜 둘인가: expires_at 으로 인한 만료는 아무도 버튼을 누르지 않고, 사용자 접근 시점에 맞추는
 * 방식은 논리가 성립하지 않는다 — **정지·만료된 사용자는 포털에 오지 않는다.** 공개 Coder 주소로
 * SSH 가 되므로 관리자가 목록을 열 때까지 기다리면 안 된다.
 *
 * ⚠️ listUsers() 안에 넣으면 안 된다. 그 함수는 워크스페이스 화면도 쓴다(소유자 이름 매핑).
 * ⚠️ 실패는 목록을 막지 않는다. 막으면 Coder 장애 때 사용자 관리를 통째로 잃는다.
 */
export async function reconcileCoderStatus(
  coder: Pick<CoderAdminClient, "listAllUsers" | "suspendUser" | "activateUser">,
  users: AdminUserView[],
  actorUserId: string | null,
  actorEmail: string,
): Promise<{ degraded: string[] }> {
  let coderUsers;
  try {
    coderUsers = await coder.listAllUsers();
  } catch {
    return { degraded: ["coder"] };
  }
  const targets: SyncTarget[] = users.map((u) => ({
    userId: u.userId, email: u.email, coderUserId: u.coderUserId, status: u.status,
  }));
  const { actions, missing } = planCoderSync(targets, coderUsers);
  const degraded = new Set<string>();
  // F1: missing 을 그냥 건너뛰면 200명 상한을 넘긴 사용자의 정지가 아무 표시 없이 안 먹는다
  // — degraded 로 화면에 보이게 하고, 누가 빠졌는지 감사에 남긴다.
  if (missing.length > 0) {
    degraded.add("coder");
    for (const m of missing) {
      await recordAudit({
        actorUserId,
        action: "coder_status_reconcile_missing",
        targetType: "user",
        targetId: m.userId,
        detail: { coderUserId: m.coderUserId, email: m.email, actorEmail },
      }).catch(() => {});
    }
  }
  if (actions.length > 0) {
    const out = await applyCoderSync(coder, actions, "reconciled", actorUserId, actorEmail);
    if (out.failed.length > 0) degraded.add("coder");
  }
  return { degraded: Array.from(degraded) };
}
