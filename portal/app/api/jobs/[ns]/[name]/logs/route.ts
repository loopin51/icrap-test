import { requireActiveUser } from "@/lib/admin/guard";
import { K8sError } from "@/lib/k8s/client";
import { readJobLogs, JobAccessError } from "@/lib/jobs/actions";
import { isDnsLabel } from "@/lib/jobs/validate";
import { checkJobNamespace, gateFail, internalFailure, json, jobsClients, k8sFailure, notConfigured } from "@/lib/jobs/http";
import { LOG_CONTAINERS, type LogContainer } from "@/lib/jobs/types";

type Ctx = { params: { ns: string; name: string } };

export async function GET(req: Request, { params }: Ctx) {
  const gate = await requireActiveUser();
  if (!gate.ok) return gateFail(gate);
  if (!isDnsLabel(params.ns) || !isDnsLabel(params.name)) return json({ error: "not_found" }, 404);
  const container = (new URL(req.url).searchParams.get("container") ?? "main") as LogContainer;
  if (!LOG_CONTAINERS.includes(container)) return json({ error: "bad_input", detail: "container 는 main·uv-install·git-clone 중 하나" }, 400);
  const clients = jobsClients();
  if (!clients) return notConfigured();
  const bad = await checkJobNamespace(clients, params.ns);
  if (bad) return bad;
  try {
    return json(await readJobLogs(clients.writer, params.ns, params.name, container, {
      userId: gate.userId, email: gate.email, isAdmin: gate.profile.role === "admin",
    }));
  } catch (e) {
    if (e instanceof JobAccessError) return json({ error: "not_found" }, 404);
    if (e instanceof K8sError) return k8sFailure(e, "api/jobs/[ns]/[name]/logs");
    return internalFailure(e, "api/jobs/[ns]/[name]/logs");
  }
}
