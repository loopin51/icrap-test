import { requireAdmin } from "@/lib/admin/guard";
import { listJobNamespaces } from "@/lib/jobs/namespaces";
import { listJobs } from "@/lib/jobs/list";
import { parseAdminExtras } from "@/lib/jobs/validate";
import { gateFail, handleSubmit, json, jobsClients, k8sFailure, notConfigured } from "@/lib/jobs/http";

export async function GET() {
  const gate = await requireAdmin();
  if (!gate.ok) return gateFail(gate);
  const clients = jobsClients();
  if (!clients) return notConfigured();
  try {
    // 잡 토큰(writer)으로 읽는다 — portal-reader 가 먼저 만료돼도 목록이 죽으면 안 된다(F2).
    return json(await listJobs(clients.writer, await listJobNamespaces(clients.writer), null));
  } catch (e) {
    return k8sFailure(e, "api/admin/jobs");
  }
}

export async function POST(req: Request) {
  const gate = await requireAdmin();
  if (!gate.ok) return gateFail(gate);
  const body = await req.json().catch(() => null);
  const extras = parseAdminExtras(body);
  if (!extras.ok) return json({ error: "bad_input", detail: extras.error }, 400);
  return handleSubmit(gate, body, { priority: extras.priority, maxRuntimeHours: extras.maxRuntimeHours });
}
