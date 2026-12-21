// 템플릿의 "환경" 파라미터(작업 환경 = 워크스페이스 이미지)를 읽는다(2026-10-08).
//
// 선택지는 템플릿의 coder_parameter "environment" 가 단일 출처다(coder-templates/*/main.tf). 포털에 목록을 적어 두면
// 템플릿과 갈라지는 순간 화면이 없는 선택지를 보여 주거나 있는 것을 숨긴다 — 스펙 카탈로그(lib/template-spec.ts)와
// 같은 판단이다. 이 파일은 클라이언트 컴포넌트도 import 하므로 서버 전용 모듈을 끌어오지 않는다.

// ⚠️ 템플릿과의 계약이다. 템플릿 쪽 이름을 바꾸면 포털이 선택지를 못 찾고 기본값으로만 만든다.
export const ENVIRONMENT_PARAMETER = "environment";

// Coder `GET /api/v2/templateversions/{id}/rich-parameters` 응답 중 쓰는 필드만.
export interface CoderTemplateParameter {
  name: string;
  display_name?: string;
  description?: string;
  type?: string;
  mutable?: boolean;
  default_value?: string;
  options?: Array<{ name: string; value: string; description?: string; icon?: string }>;
}

export interface EnvironmentChoice { value: string; label: string; description: string }
export interface TemplateEnvironments { defaultValue: string; choices: EnvironmentChoice[] }

// 값 모양. 템플릿 쪽 값(`ai`·`cfd`)이 이 모양이고, 요청 본문을 그대로 Coder 에 넘기지 않게 라우트도 이것으로 거른다.
const VALUE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export function isEnvironmentValue(v: unknown): v is string {
  return typeof v === "string" && VALUE.test(v);
}

// 환경 파라미터가 없거나 선택지가 하나 이하면 null — 고를 것이 없으므로 화면에 선택지를 그리지 않고,
// 생성 요청에도 값을 싣지 않는다(템플릿 기본값을 쓴다).
export function parseTemplateEnvironments(params: CoderTemplateParameter[]): TemplateEnvironments | null {
  if (!Array.isArray(params)) return null;
  const p = params.find((x) => x?.name === ENVIRONMENT_PARAMETER);
  if (!p || !Array.isArray(p.options)) return null;
  const choices = p.options
    .filter((o) => isEnvironmentValue(o?.value))
    .map((o) => ({ value: o.value, label: o.name || o.value, description: o.description ?? "" }));
  if (choices.length < 2) return null;
  // 기본값이 선택지에 없으면(템플릿 실수) 첫 선택지를 기본으로 보여 준다. 그래도 값은 선택지 안에서만 나간다.
  const defaultValue = choices.some((c) => c.value === p.default_value) ? (p.default_value as string) : choices[0].value;
  return { defaultValue, choices };
}

// 화면에서 템플릿(크기)을 바꿔도 고른 환경을 유지한다. 새 템플릿에 그 값이 없으면 그 템플릿의 기본값으로 돌린다.
export function resolveEnvironment(envs: TemplateEnvironments | null, wanted: string | null): string | null {
  if (!envs) return null;
  return wanted && envs.choices.some((c) => c.value === wanted) ? wanted : envs.defaultValue;
}
