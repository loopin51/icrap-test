import { redirect } from "next/navigation";
import { requireActiveUser, loginRedirectFor } from "@/lib/admin/guard";
import { ClusterView } from "@/components/cluster-view";
import { PageShell } from "@/components/page-shell";

export const dynamic = "force-dynamic";

export default async function ClusterPage() {
  const gate = await requireActiveUser();
  if (!gate.ok) redirect(loginRedirectFor(gate));

  return (
    <PageShell title="클러스터 현황" isAdmin={gate.profile.role === "admin"}>
      <ClusterView />
    </PageShell>
  );
}
