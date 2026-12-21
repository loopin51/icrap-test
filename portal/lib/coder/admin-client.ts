import { makeCoderRequester } from "./request";
import type { CoderWorkspace } from "./types";

// Coder 자체 감사 로그 한 줄(GET /api/v2/audit). 쓰는 필드만 적는다 — diff 등은 무시한다.
export interface CoderAuditLog {
  id: string;
  time: string;
  ip?: string;
  user_agent?: string;
  resource_type: string;
  resource_id: string;
  resource_target?: string;
  action: string;
  status_code: number;
  additional_fields?: Record<string, unknown> | null;
  description?: string;
  user?: { id: string; username: string } | null;
}

export interface CoderUserSummary {
  id: string;
  status: string;
}

/**
 * 관리자 세션이 필요한 호출만 여기 둔다. 기존 CoderClient 에 섞지 않는 이유는 per-user
 * 토큰으로 만든 클라이언트에 관리자 메서드가 딸려 가면 코드를 읽는 사람이 어느 호출이
 * 누구의 자격으로 나가는지 알 수 없어지기 때문이다. 파일 경계가 곧 자격의 경계다.
 */
export interface CoderAdminClient {
  listAllWorkspaces(): Promise<CoderWorkspace[]>;
  setTransition(workspaceId: string, transition: "start" | "stop" | "delete"): Promise<void>;
  suspendUser(coderUserId: string): Promise<void>;
  activateUser(coderUserId: string): Promise<void>;
  listAllUsers(): Promise<CoderUserSummary[]>;
  /** dateFrom 은 날짜(YYYY-MM-DD)다 — Coder 검색어가 날짜 단위만 받는다. 최신순으로 온다. */
  listAuditLogs(opts: { dateFrom: string | null; offset: number; limit: number }): Promise<{ logs: CoderAuditLog[]; count: number }>;
}

export interface CoderAdminClientOptions {
  baseUrl: string;
  getToken: () => Promise<string>;
  onUnauthorized?: () => void;
}

// Coder 가 한 번에 주는 상한(spec §9.4). 워크스페이스 목록은 listAllWorkspaces 가 페이지를 이어 읽는다.
const PAGE_LIMIT = 200;
// 워크스페이스 페이지 수 상한 — 응답이 끝나지 않는 이상한 서버에서 무한히 돌지 않게 한다. 넘으면 던진다.
const MAX_WORKSPACE_PAGES = 100;

export function makeCoderAdminClient(opts: CoderAdminClientOptions): CoderAdminClient {
  const req = makeCoderRequester(opts);

  return {
    // ⚠️ 완전한 목록이거나 던진다 — 일부만 돌려주지 않는다. 이 목록은 "이 사람에게 워크스페이스가 남았는가"
    // (계정 삭제 가드)와 "이 id 의 대상이 있는가"(삭제·회수 예고 조회)를 판정하는 데 쓰인다. 200개에서
    // 조용히 잘리면 가드는 통과하고 대상은 404 가 된다.
    async listAllWorkspaces() {
      const all: CoderWorkspace[] = [];
      for (let page = 0; page < MAX_WORKSPACE_PAGES; page++) {
        const body = await req<{ workspaces?: CoderWorkspace[]; count?: number }>(
          `/api/v2/workspaces?limit=${PAGE_LIMIT}&offset=${all.length}`,
        );
        const batch = body.workspaces ?? [];
        all.push(...batch);
        // count 는 limit/offset 과 무관한 전체 개수다. 없으면 "한 페이지가 덜 찼다" 로 끝을 안다.
        if (typeof body.count === "number") {
          if (all.length >= body.count) return all;
          // 아직 모자라는데 빈 페이지가 왔다 — 완전하다고 보증할 수 없다.
          if (batch.length === 0) break;
        } else if (batch.length < PAGE_LIMIT) {
          return all;
        }
      }
      throw new Error("워크스페이스 목록을 끝까지 읽지 못했습니다(페이지가 끝나지 않거나 개수가 맞지 않음).");
    },
    setTransition: (id, transition) =>
      req<void>(`/api/v2/workspaces/${id}/builds`, { method: "POST", body: JSON.stringify({ transition }) }),
    // F3: 실물 검증 완료(2026-09-10, Coder v2.35.1 codersdk/users.go 의 UpdateUserStatus 소스
    // 확인 — raw.githubusercontent.com/coder/coder/v2.35.1/codersdk/users.go:619-641). 실제
    // 계약은 `PUT /api/v2/users/{user}/status/suspend`, 본문 없음(`nil`). 계획이 적어 둔
    // `PUT .../status` + `{status:"suspended"}` 본문은 이 버전 기준 틀렸다(404 가능성 높음).
    suspendUser: (coderUserId) =>
      req<void>(`/api/v2/users/${coderUserId}/status/suspend`, { method: "PUT" }),
    // Task 1 에서 실물 확인: PUT .../status/activate, 본문 없음. suspend 와 대칭이다.
    activateUser: (coderUserId) =>
      req<void>(`/api/v2/users/${coderUserId}/status/activate`, { method: "PUT" }),
    // 전파 판정에 필요한 것은 id 와 status 뿐이다. 나머지 필드를 들고 다니면 이 목록이
    // 어디까지 쓰이는지 읽는 사람이 알 수 없어진다.
    async listAllUsers() {
      const body = await req<{ users?: Array<{ id: string; status: string }> }>(
        `/api/v2/users?limit=${PAGE_LIMIT}`,
      );
      return (body.users ?? []).map((u) => ({ id: u.id, status: u.status }));
    },
    async listAuditLogs({ dateFrom, offset, limit }) {
      const q = dateFrom ? `&q=${encodeURIComponent(`date_from:${dateFrom}`)}` : "";
      const body = await req<{ audit_logs?: CoderAuditLog[]; count?: number }>(
        `/api/v2/audit?limit=${limit}&offset=${offset}${q}`,
      );
      return { logs: body.audit_logs ?? [], count: body.count ?? 0 };
    },
  };
}
