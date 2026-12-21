import { listAudit, listAuditActions, parseAuditFilter, type AuditPage } from "@/lib/admin/audit-list";
import { importCoderAudit } from "@/lib/admin/coder-audit";
import { adminCoder } from "@/lib/http";
import { requireAdminPage } from "@/lib/admin/guard";
import { AuditTable } from "@/components/admin/audit-table";
import { Notice } from "@/components/ui/form-message";

export const dynamic = "force-dynamic";

// Coder 감사 로그 가져오기를 기다리는 최대 시간. 넘거나 실패하면 이미 있는 기록만 보여 준다(화면은 산다).
const IMPORT_WAIT_MS = 5_000;

async function importQuietly(): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${IMPORT_WAIT_MS / 1000}초 안에 끝나지 않음`)), IMPORT_WAIT_MS);
    });
    await Promise.race([importCoderAudit(adminCoder().coder), timeout]);
    return null;
  } catch (e) {
    console.error("[audit] Coder 감사 로그를 가져오지 못했습니다:", (e as Error).message);
    return "Coder 쪽 기록(Coder 웹 UI 에서 한 워크스페이스 생성·시작·정지·삭제 등)을 가져오지 못했습니다. 포털 기록만 보입니다.";
  } finally {
    clearTimeout(timer);
  }
}

// 게이트는 이 페이지가 직접 한다(layout 에만 맡기면 안 된다 — requireAdminPage 주석 참고). 열 때마다
// Coder 감사 로그를 덧붙여 가져오므로(audit_log 쓰기 + Coder 호출) 게이트 앞에서 아무것도 하면 안 된다.
export default async function AdminAuditPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  await requireAdminPage();
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(searchParams)) if (typeof v === "string") params.set(k, v);
  const filter = parseAuditFilter(params);

  // 가져오기를 먼저 끝낸다 — 그래야 이번에 가져온 행이 이 화면에 바로 보인다.
  const importNotice = await importQuietly();

  let page: AuditPage = { rows: [], nextCursor: null };
  let actions: string[] = [];
  let error: string | null = null;
  try {
    [page, actions] = await Promise.all([listAudit(filter), listAuditActions()]);
  } catch {
    error = "감사 기록을 불러오지 못했습니다.";
  }

  return (
    <>
      <Notice tone="error" className="mb-4">{error}</Notice>
      <Notice className="mb-4">{importNotice}</Notice>
      <AuditTable page={page} filter={filter} actions={actions} />
    </>
  );
}
