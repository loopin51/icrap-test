import { requireAdminPage } from "@/lib/admin/guard";
import { JobsView } from "@/components/jobs/jobs-view";

export const dynamic = "force-dynamic";

// 게이트는 이 페이지가 직접 한다(layout 에만 맡기면 안 된다). API 도 각자 requireAdmin 을 다시 본다.
export default async function AdminJobsPage() {
  await requireAdminPage();
  return <JobsView mode="admin" />;
}
