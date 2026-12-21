import { redirect } from "next/navigation";
import { requireActiveUser, loginRedirectFor } from "@/lib/admin/guard";
import { JobsView } from "@/components/jobs/jobs-view";
import { PageShell } from "@/components/page-shell";

export const dynamic = "force-dynamic";

export default async function JobsPage() {
  const gate = await requireActiveUser();
  if (!gate.ok) redirect(loginRedirectFor(gate));

  return (
    <PageShell title="배치 잡" isAdmin={gate.profile.role === "admin"}>
      <JobsView mode="researcher" />
    </PageShell>
  );
}
