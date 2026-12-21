import type { CoderUser, CoderTemplate, CoderWorkspace, Transition } from "./types";
import type { CoderTemplateResource } from "@/lib/template-spec";
import type { CoderTemplateParameter } from "@/lib/template-environment";
import { makeCoderRequester } from "./request";

// 기존 임포트 경로(`@/lib/coder/client`)를 유지하기 위해 재수출한다 — 실제 정의는
// 전송 로직과 함께 request.ts 에 있다.
export { CoderError } from "./request";

export interface CoderClient {
  createUser(input: { email: string; username: string; password: string; organizationIds: string[] }): Promise<CoderUser>;
  createUserToken(userId: string): Promise<string>;
  getUser(usernameOrId: string): Promise<CoderUser>;
  getMe(): Promise<CoderUser>;
  listTemplates(orgId: string): Promise<CoderTemplate[]>;
  listTemplateVersionResources(versionId: string): Promise<CoderTemplateResource[]>;
  listTemplateVersionParameters(versionId: string): Promise<CoderTemplateParameter[]>;
  listMyWorkspaces(): Promise<CoderWorkspace[]>;
  // parameters: 템플릿 파라미터 값. 포털이 싣는 것은 "환경" 하나뿐이다(lib/template-environment.ts). 비우면 템플릿 기본값.
  createWorkspace(input: { templateId: string; name: string; parameters?: Array<{ name: string; value: string }> }): Promise<CoderWorkspace>;
  // templateVersionId: 시작 빌드를 그 템플릿 버전에 고정한다. 없으면 Coder 는 직전 빌드의 버전을 그대로 쓴다.
  setTransition(workspaceId: string, transition: Transition, opts?: { templateVersionId?: string }): Promise<void>;
  getWorkspace(id: string): Promise<CoderWorkspace>;
  // 호출한 사용자 본인의 세션 키(Coder /cli-auth 가 만드는 것과 같다). 키 형식은 "<id>-<secret>" 이고 id 는 앞 10자다.
  createSessionKey(): Promise<{ id: string; key: string }>;
  deleteMyKey(id: string): Promise<void>;
}

/**
 * 정적 토큰(`token`) 또는 토큰 공급자(`getToken` + `onUnauthorized`) 중 하나로 만든다.
 * 공급자를 쓰면 401을 만났을 때 onUnauthorized로 캐시를 버리게 하고 **딱 한 번** 재시도한다
 * (Coder가 관리자 토큰 수명을 7일로 제한해 만료가 일상이므로 — lib/coder/admin-session.ts 참고).
 */
export type CoderClientOptions =
  | { baseUrl: string; token: string }
  | { baseUrl: string; getToken: () => Promise<string>; onUnauthorized?: () => void };

export function makeCoderClient(opts: CoderClientOptions): CoderClient {
  const baseUrl = opts.baseUrl;
  const getToken = "token" in opts ? async () => opts.token : opts.getToken;
  const onUnauthorized = "token" in opts ? undefined : opts.onUnauthorized;
  const req = makeCoderRequester({ baseUrl, getToken, onUnauthorized });

  return {
    createUser: (i) =>
      req<CoderUser>("/api/v2/users", { method: "POST", body: JSON.stringify({ email: i.email, username: i.username, password: i.password, login_type: "password", organization_ids: i.organizationIds }) }),
    // 이름은 사용자마다 유일해야 한다(같으면 409). 동시 첫 접속은 같은 밀리초에 토큰을 두 번 만들 수 있어 꼬리표를 붙인다.
    createUserToken: async (userId) =>
      (await req<{ key: string }>(`/api/v2/users/${userId}/keys/tokens`, { method: "POST", body: JSON.stringify({ token_name: `portal-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`, scope: "all" }) })).key,
    getUser: (u) => req<CoderUser>(`/api/v2/users/${u}`),
    getMe: () => req<CoderUser>("/api/v2/users/me"),
    listTemplates: (orgId) => req<CoderTemplate[]>(`/api/v2/organizations/${orgId}/templates`),
    listTemplateVersionResources: (versionId) =>
      req<CoderTemplateResource[]>(`/api/v2/templateversions/${versionId}/resources`),
    listMyWorkspaces: async () => (await req<{ workspaces: CoderWorkspace[] }>(`/api/v2/workspaces?q=${encodeURIComponent("owner:me")}`)).workspaces ?? [],
    listTemplateVersionParameters: (versionId) =>
      req<CoderTemplateParameter[]>(`/api/v2/templateversions/${versionId}/rich-parameters`),
    createWorkspace: (i) =>
      req<CoderWorkspace>("/api/v2/users/me/workspaces", {
        method: "POST",
        body: JSON.stringify(i.parameters?.length
          ? { template_id: i.templateId, name: i.name, rich_parameter_values: i.parameters }
          : { template_id: i.templateId, name: i.name }),
      }),
    setTransition: (id, transition, opts) =>
      req<void>(`/api/v2/workspaces/${id}/builds`, {
        method: "POST",
        body: JSON.stringify(opts?.templateVersionId ? { transition, template_version_id: opts.templateVersionId } : { transition }),
      }),
    getWorkspace: (id) => req<CoderWorkspace>(`/api/v2/workspaces/${id}`),
    // Coder /cli-auth 가 쓰는 것과 같은 세션 키다(쓸 때마다 연장). 키 형식은 "<id>-<secret>".
    createSessionKey: async () => {
      const { key } = await req<{ key: string }>("/api/v2/users/me/keys", { method: "POST" });
      return { id: key.split("-")[0], key };
    },
    deleteMyKey: (id) => req<void>(`/api/v2/users/me/keys/${encodeURIComponent(id)}`, { method: "DELETE" }),
  };
}
