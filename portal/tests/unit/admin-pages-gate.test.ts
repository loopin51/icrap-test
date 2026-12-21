import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import * as ReactNs from "react";

// vitest(esbuild)는 classic JSX 를 쓴다 — 페이지의 JSX 가 React 전역을 찾는다.
(globalThis as unknown as { React: typeof ReactNs }).React = ReactNs;

// redirect 는 실제로는 NEXT_REDIRECT 를 던진다 — 이후 코드가 실행되지 않는다는 점이 핵심이다.
class Redirected extends Error {}
const redirect = vi.fn((to: string) => { throw new Redirected(to); });
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

// 게이트 아래 계층(세션·프로필)을 목으로 둔다 — 실제 requireAdminPage 가 그대로 돈다.
const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: () => ({ auth: { getUser } }) }));
const ensureProfile = vi.fn();
vi.mock("@/lib/admin/profiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/profiles")>()),
  ensureProfile: (...a: unknown[]) => ensureProfile(...a),
}));

type Gate = { user: { id: string; email: string } | null; profile?: { role: string; status: string; expiresAt: string | null } | Error };
const setGate = ({ user, profile }: Gate) => {
  getUser.mockResolvedValue({ data: { user } });
  if (profile instanceof Error) ensureProfile.mockRejectedValue(profile);
  else ensureProfile.mockResolvedValue({ userId: "a1", displayName: null, ...profile });
};

// 데이터 계층 — 게이트가 닫혔을 때 하나라도 불리면 안 된다.
const data = {
  listUsers: vi.fn(async () => []),
  listAudit: vi.fn(async () => ({ rows: [], nextCursor: null })),
  listAuditActions: vi.fn(async () => []),
  importCoderAudit: vi.fn(async () => undefined),
  listAdminWorkspaces: vi.fn(async () => ({ items: [], degraded: [] })),
  attachReclaims: vi.fn(async (items: unknown[]) => ({ ok: true, items })),
  reconcileCoderStatus: vi.fn(async () => ({ degraded: [] })),
  collectTeamsOverview: vi.fn(async () => ({})),
  syncTeamRosterQuietly: vi.fn(async () => ({ ok: true })),
  syncWorkspacePolicyQuietly: vi.fn(async () => ({ ok: true })),
};
vi.mock("@/lib/admin/users", () => ({ listUsers: () => data.listUsers() }));
vi.mock("@/lib/admin/audit-list", () => ({
  listAudit: () => data.listAudit(),
  listAuditActions: () => data.listAuditActions(),
  parseAuditFilter: () => ({}),
}));
vi.mock("@/lib/admin/coder-audit", () => ({ importCoderAudit: () => data.importCoderAudit() }));
vi.mock("@/lib/admin/coder-sync", () => ({ reconcileCoderStatus: () => data.reconcileCoderStatus() }));
vi.mock("@/lib/admin/teams", () => ({ collectTeamsOverview: () => data.collectTeamsOverview() }));
vi.mock("@/lib/jobs/team-roster", () => ({ syncTeamRosterQuietly: () => data.syncTeamRosterQuietly() }));
vi.mock("@/lib/workspace-policy", () => ({ syncWorkspacePolicyQuietly: () => data.syncWorkspacePolicyQuietly() }));
vi.mock("@/lib/jobs/http", () => ({ jobsClients: () => ({ writer: {}, reader: {} }) }));
vi.mock("@/lib/jobs/namespaces", () => ({ listTeamNamespaces: async () => [] }));
vi.mock("@/lib/http", () => ({ adminCoder: () => ({ coder: {} }) }));
vi.mock("@/lib/k8s/client", () => ({
  clusterConfig: () => null, jobsClusterConfig: () => null, makeK8sClient: () => ({}),
}));
// 화면 컴포넌트는 이 시험의 관심사가 아니다.
vi.mock("@/components/admin/audit-table", () => ({ AuditTable: () => null }));
vi.mock("@/components/admin/team-cards", () => ({ TeamCards: () => null }));
vi.mock("@/components/admin/token-admin", () => ({ TokenAdmin: () => null }));
vi.mock("@/components/admin/admin-workspace-table", () => ({ AdminWorkspaceTable: () => null }));
vi.mock("@/components/admin/people-table", () => ({ PeopleTable: () => null }));
vi.mock("@/components/jobs/jobs-view", () => ({ JobsView: () => null }));
vi.mock("@/components/site-nav", () => ({ SiteNav: () => null }));

import AdminAuditPage from "@/app/admin/audit/page";
import AdminPeoplePage from "@/app/admin/people/page";
import AdminTeamsPage from "@/app/admin/teams/page";
import AdminJobsPage from "@/app/admin/jobs/page";

const pages: Array<[string, () => Promise<unknown>]> = [
  ["audit", () => AdminAuditPage({ searchParams: {} })],
  ["people", () => AdminPeoplePage()],
  ["teams", () => AdminTeamsPage()],
  ["jobs", () => AdminJobsPage() as Promise<unknown>],
];

const U = { id: "a1", email: "a@lab.local" };
const deniedCases: Array<[string, Gate, string]> = [
  ["미인증", { user: null }, "/login"],
  ["비관리자", { user: U, profile: { role: "researcher", status: "active", expiresAt: null } }, "/dashboard"],
  ["정지된 관리자", { user: U, profile: { role: "admin", status: "suspended", expiresAt: null } }, "/dashboard"],
  ["만료된 관리자", { user: U, profile: { role: "admin", status: "active", expiresAt: "2026-01-01T00:00:00Z" } }, "/dashboard"],
  ["프로필 읽기 실패", { user: U, profile: new Error("db down") }, "/dashboard"],
];

beforeEach(() => {
  vi.clearAllMocks();
  setGate({ user: U, profile: { role: "admin", status: "active", expiresAt: null } });
});

describe("app/admin/** 페이지는 layout 과 무관하게 스스로 게이트한다 (F0)", () => {
  for (const [name, render] of pages) {
    for (const [label, gate, to] of deniedCases) {
      it(`${name}: ${label}이면 redirect(${to}) 하고 데이터 계층을 한 번도 부르지 않는다`, async () => {
        setGate(gate);
        await expect(render()).rejects.toBeInstanceOf(Redirected);
        expect(redirect).toHaveBeenCalledWith(to);
        for (const fn of Object.values(data)) expect(fn).not.toHaveBeenCalled();
      });
    }
  }

  it("audit: 비관리자는 importCoderAudit(audit_log 쓰기 + Coder 호출)를 일으키지 못한다", async () => {
    setGate({ user: null });
    await expect(AdminAuditPage({ searchParams: {} })).rejects.toBeInstanceOf(Redirected);
    expect(data.importCoderAudit).not.toHaveBeenCalled();
  });

  it("people: 게이트가 닫히면 listUsers·조정이 돌지 않는다", async () => {
    setGate({ user: U, profile: { role: "researcher", status: "active", expiresAt: null } });
    await expect(AdminPeoplePage()).rejects.toBeInstanceOf(Redirected);
    expect(data.listUsers).not.toHaveBeenCalled();
    expect(data.reconcileCoderStatus).not.toHaveBeenCalled();
  });

  it("관리자는 통과해 데이터를 읽는다", async () => {
    await AdminPeoplePage();
    expect(redirect).not.toHaveBeenCalled();
    expect(data.listUsers).toHaveBeenCalled();
    expect(data.reconcileCoderStatus).toHaveBeenCalled();
    await AdminAuditPage({ searchParams: {} });
    expect(data.importCoderAudit).toHaveBeenCalled();
  });
});

// 새 관리자 페이지가 게이트를 빠뜨리는 것을 구조적으로 막는다.
describe("app/admin/**/page.tsx 전부가 requireAdminPage 를 부른다", () => {
  const root = path.resolve(__dirname, "../../app/admin");
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f === "page.tsx") found.push(p);
    }
  };
  walk(root);

  it("페이지를 찾았다", () => expect(found.length).toBeGreaterThanOrEqual(4));
  for (const p of found) {
    it(path.relative(root, p), () => {
      expect(readFileSync(p, "utf8")).toMatch(/await requireAdminPage\(\)/);
    });
  }
});
