import { requireActiveUser } from "@/lib/admin/guard";
import { K8sError } from "@/lib/k8s/client";
import { cancelJob, JobAccessError } from "@/lib/jobs/actions";
import { isDnsLabel } from "@/lib/jobs/validate";
import { checkJobNamespace, gateFail, internalFailure, json, jobsClients, k8sFailure, notConfigured } from "@/lib/jobs/http";

type Ctx = { params: { ns: string; name: string } };

export async function DELETE(_req: Request, { params }: Ctx) {
  const gate = await requireActiveUser();
  if (!gate.ok) return gateFail(gate);
  // 경로 값이 k8s API 경로에 그대로 이어 붙으므로 이름 규칙부터 본다(../ 차단).
  if (!isDnsLabel(params.ns) || !isDnsLabel(params.name)) return json({ error: "not_found" }, 404);
  const clients = jobsClients();
  if (!clients) return notConfigured();
  const bad = await checkJobNamespace(clients, params.ns);
  if (bad) return bad;
  try {
    const result = await cancelJob(clients.writer, params.ns, params.name, {
      userId: gate.userId, email: gate.email, isAdmin: gate.profile.role === "admin",
    });
    return json({ ok: true, result });
  } catch (e) {
    if (e instanceof JobAccessError) return json({ error: "not_found" }, 404);
    if (e instanceof K8sError) return k8sFailure(e, "api/jobs/[ns]/[name]");
    return internalFailure(e, "api/jobs/[ns]/[name]");
  }
}
