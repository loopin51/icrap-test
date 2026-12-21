import { z } from "zod";
import { DEFAULT_IMAGE_ID, findImage } from "./images";
import type { JobInput, Priority } from "./types";

const NAME = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;
const REF = /^[A-Za-z0-9._/-]{1,200}$/;
const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export const DEFAULT_MAX_RUNTIME_HOURS = 72;

// 이번 슬라이스는 공개 저장소만 받는다(spec §2.4). https 외 스킴은 git 이 로컬 파일·ssh·임의
// 명령 전송을 해석하는 통로가 된다. URL 에 자격증명을 넣는 것도 막는다 — annotation 과 감사
// 기록에 그대로 남는다.
function isPublicHttpsUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.username === "" && u.password === "" && u.hostname !== "";
  } catch {
    return false;
  }
}

const jobInputSchema = z.object({
  name: z.string().regex(NAME, "이름은 소문자·숫자·하이픈 40자 이내이고 영숫자로 시작·끝나야 합니다"),
  repo: z.string().max(500).refine(isPublicHttpsUrl, "저장소는 https:// 공개 URL 이어야 합니다"),
  ref: z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    // `-` 로 시작하는 ref 는 git 이 옵션으로 해석한다(--upload-pack 등). 정규식이 막지 못하므로 따로 거부한다.
    .refine((v) => v === null || (REF.test(v) && !v.startsWith("-")), "ref 는 브랜치·태그·커밋 SHA 여야 합니다"),
  command: z.string().max(4000, "명령은 4000자 이내여야 합니다").refine((v) => v.trim().length > 0, "명령이 비어 있습니다"),
  gpus: z.number().int().min(0).max(8).default(1),
  imageId: z.string().default(DEFAULT_IMAGE_ID).refine((id) => findImage(id) !== null, "카탈로그에 없는 이미지입니다"),
  // 2026-10-11 에 없앤 옵션(잡 환경이 uv 로 바뀌었다). 예전 API 클라이언트가 true 를 보내면 조용히 무시하지 않고
  // 거부한다 — 설치될 줄 알았던 패키지가 없어 잡이 한참 기다린 뒤 실행 중에 실패하는 것보다 제출 시점에 아는 편이 낫다.
  installRequirements: z
    .literal(false, { errorMap: () => ({ message: "requirements.txt 설치 옵션은 없어졌습니다. pyproject.toml(uv)로 의존성을 선언하거나 명령에서 uv pip install -r requirements.txt 를 실행하세요" }) })
    .optional(),
  vram: z.enum(["any", "24g"]).default("any"),
});

const adminExtrasSchema = z.object({
  priority: z.enum(["low", "high"]).default("low"),
  maxRuntimeHours: z.number().int().min(1).max(168).default(DEFAULT_MAX_RUNTIME_HOURS),
});

function firstIssue(e: z.ZodError): string {
  const i = e.issues[0];
  return i ? `${i.path.join(".") || "body"}: ${i.message}` : "잘못된 입력입니다";
}

export function parseJobInput(body: unknown): { ok: true; input: JobInput } | { ok: false; error: string } {
  const r = jobInputSchema.safeParse(body);
  if (!r.success) return { ok: false, error: firstIssue(r.error) };
  const { installRequirements: _removed, ...input } = r.data;
  return { ok: true, input };
}

export function parseAdminExtras(body: unknown): { ok: true; priority: Priority; maxRuntimeHours: number } | { ok: false; error: string } {
  const r = adminExtrasSchema.safeParse(body ?? {});
  return r.success ? { ok: true, ...r.data } : { ok: false, error: firstIssue(r.error) };
}

// 라우트 경로의 ns·name 은 k8s API 경로에 그대로 이어 붙는다. 이 검사가 경로 조작(../)을 막는다.
export function isDnsLabel(v: string): boolean {
  return DNS_LABEL.test(v);
}
