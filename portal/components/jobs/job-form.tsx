"use client";
import { useId, useMemo, useState } from "react";
import type { JobOptions, Priority, VramNeed } from "@/lib/jobs/types";
import { allowedGpuClasses, maxGpus } from "@/lib/jobs/gpu-classes";
import { imagesFor } from "@/lib/jobs/images";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldHint, Label } from "@/components/ui/label";
import { FormError } from "@/components/ui/form-message";

export interface JobDraft {
  name: string; repo: string; ref: string; command: string; gpus: number;
  imageId: string; vram: VramNeed;
  priority: Priority; maxRuntimeHours: number;
}

export const SUBMIT_ERROR_TEXT: Record<string, string> = {
  bad_input: "입력을 확인하세요.",
  team_not_assigned: "팀이 배정되지 않았습니다. 관리자에게 요청하세요.",
  team_misconfigured: "잡 네임스페이스가 없습니다. 관리자에게 알려 주세요.",
  shared_volume_unavailable: "팀 공유 볼륨이 준비되지 않았습니다. 관리자에게 알려 주세요.",
  no_gpu_class_available: "조건(GPU 장수·VRAM·이미지)을 만족하는 GPU 노드가 없습니다.",
  gpu_classes_unavailable: "GPU 노드 정보를 읽지 못해 GPU 잡을 받을 수 없습니다. CPU 잡은 제출할 수 있습니다.",
  jobs_token_expired: "잡 토큰이 만료됐습니다. 관리자에게 토큰 갱신을 요청하세요.",
  cluster_unreachable: "클러스터에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.",
  team_lookup_failed: "팀 정보를 확인하지 못했습니다. 잠시 뒤 다시 시도하세요.",
  job_rejected: "클러스터가 잡을 거부했습니다.",
  // 카탈로그(lib/jobs/images.ts) 밖 이미지 id — job_rejected 와 구분해 이미지 선택 문제임을 알려준다.
  unknown_image: "선택한 이미지를 쓸 수 없습니다. 목록에서 다시 골라 주세요.",
  // 생성 요청 타임아웃(504) — 잡이 실제로 만들어졌을 수 있어 job_rejected 와 다르게 안내한다.
  submit_unknown: "결과를 알 수 없습니다 — 목록을 확인하세요. 이미 만들어졌을 수 있습니다.",
};

// 서버가 우리 문구로 구체 사유를 덧붙이는 코드만 detail 을 보여 준다. 그 밖의 코드는 서버가 업스트림 오류를
// 로그로만 남기므로 화면에도 코드별 기본 문구만 쓴다(내부 주소가 화면으로 새지 않게 이중으로 막는다).
const DETAIL_SHOWN = new Set(["bad_input", "shared_volume_unavailable", "unknown_image", "no_gpu_class_available"]);

// 네이티브 select·textarea 도 Input 과 같은 칸 모양(40px, surface 채움, hairline, 포커스 잉크 링)으로 맞춘다.
const select = "h-10 w-full min-w-0 rounded-md border border-input bg-card px-3 font-mono text-sm transition-colors hover:border-border-strong focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
const textarea = "w-full min-w-0 rounded-md border border-input bg-card p-3 font-mono text-sm transition-colors placeholder:text-muted-foreground/80 hover:border-border-strong focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export function emptyDraft(o: JobOptions): JobDraft {
  const canGpu = o.gpuClasses !== null && maxGpus(o.gpuClasses, "any") > 0;
  return {
    name: "", repo: "", ref: "", command: "", gpus: canGpu ? 1 : 0,
    imageId: canGpu ? o.defaultImageId : "python-3.12-cpu", vram: "any",
    priority: "low", maxRuntimeHours: 72,
  };
}

export function JobForm({ options, initial, mode, onSubmitted }: {
  options: JobOptions; initial: JobDraft; mode: "researcher" | "admin"; onSubmitted: () => void;
}) {
  const [d, setD] = useState<JobDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const f = (name: string) => `${id}-${name}`;
  const set = <K extends keyof JobDraft>(k: K, v: JobDraft[K]) => setD((prev) => ({ ...prev, [k]: v }));

  const classes = options.gpuClasses;
  const gpuMax = classes ? maxGpus(classes, d.vram) : 0;
  const allowed = useMemo(() => (classes && d.gpus > 0 ? allowedGpuClasses(classes, d.gpus, d.vram) : []), [classes, d.gpus, d.vram]);
  const images = imagesFor(d.gpus, allowed);
  // 선택한 이미지가 조건 변경으로 목록에서 빠지면 첫 항목으로 옮긴다 — 안 보이는 값을 보내지 않는다.
  const imageId = images.some((i) => i.id === d.imageId) ? d.imageId : images[0]?.id ?? "";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const body = {
      name: d.name, repo: d.repo, ref: d.ref || null, command: d.command, gpus: d.gpus,
      imageId, vram: d.vram,
      ...(mode === "admin" ? { priority: d.priority, maxRuntimeHours: d.maxRuntimeHours } : {}),
    };
    const r = await fetch(mode === "admin" ? "/api/admin/jobs" : "/api/jobs", { method: "POST", body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) {
      const base = SUBMIT_ERROR_TEXT[data?.error] ?? "제출하지 못했습니다.";
      setError(data?.detail && DETAIL_SHOWN.has(data?.error) ? `${base} (${data.detail})` : base);
      return;
    }
    setD({ ...initial, name: "", command: d.command, repo: d.repo, ref: d.ref });
    onSubmitted();
  }

  const noGpuMatch = d.gpus > 0 && classes !== null && allowed.length === 0;
  return (
    <form onSubmit={submit} aria-label="잡 제출" className="flex flex-col gap-5 border-b border-border p-4 sm:p-5">
      <div className="grid gap-4 md:grid-cols-2">
        <Field>
          <Label htmlFor={f("name")}>이름</Label>
          <Input id={f("name")} required value={d.name} onChange={(e) => set("name", e.target.value)} placeholder="resnet-lr-sweep" autoComplete="off" />
        </Field>
        <Field>
          <Label htmlFor={f("repo")}>저장소 (공개 https)</Label>
          <Input id={f("repo")} required inputMode="url" value={d.repo} onChange={(e) => set("repo", e.target.value)} placeholder="https://github.com/org/repo" autoComplete="off" />
        </Field>
        <Field>
          <Label htmlFor={f("ref")}>ref</Label>
          <Input id={f("ref")} value={d.ref} onChange={(e) => set("ref", e.target.value)} placeholder="main" aria-describedby={f("ref-hint")} autoComplete="off" />
          <FieldHint id={f("ref-hint")}>브랜치·태그·커밋. 비우면 기본 브랜치.</FieldHint>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field>
            <Label htmlFor={f("gpus")}>코드가 쓰는 GPU</Label>
            <select id={f("gpus")} className={select} value={d.gpus} onChange={(e) => set("gpus", Number(e.target.value))}>
              {Array.from({ length: gpuMax + 1 }, (_, n) => <option key={n} value={n}>{n === 0 ? "0 (CPU 전용)" : `${n}장`}</option>)}
            </select>
          </Field>
          <Field>
            <Label htmlFor={f("vram")}>필요한 VRAM</Label>
            <select id={f("vram")} className={select} value={d.vram} disabled={d.gpus === 0} onChange={(e) => set("vram", e.target.value as VramNeed)}>
              <option value="any">상관없음</option>
              <option value="24g">24GB 이상</option>
            </select>
          </Field>
        </div>
      </div>

      <Field>
        <Label htmlFor={f("command")}>명령</Label>
        <textarea id={f("command")} required rows={3} value={d.command} onChange={(e) => set("command", e.target.value)}
          className={textarea} spellCheck={false} aria-describedby={f("command-hint")}
          placeholder={"python train.py --epochs 100 --ckpt $RUN_DIR/checkpoint.pt"} />
        <FieldHint id={f("command-hint")}>
          저장소 루트에서 uv 가상환경(<code>.venv</code>)을 켠 채 실행합니다. <code>pyproject.toml</code> 에{" "}
          <code>[project]</code> 가 있으면 <code>uv sync</code> 로 의존성을 먼저 설치하고, 없으면 이미지의 패키지를 그대로 씁니다.
        </FieldHint>
      </Field>

      <div className="flex flex-wrap items-end gap-4">
        <Field className="w-full sm:w-auto sm:min-w-[240px]">
          <Label htmlFor={f("image")}>이미지</Label>
          <select id={f("image")} className={select} value={imageId} onChange={(e) => set("imageId", e.target.value)}>
            {images.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
          </select>
        </Field>
        {mode === "admin" ? (
          <>
            <Field>
              <Label htmlFor={f("priority")}>우선순위</Label>
              <select id={f("priority")} className={select} value={d.priority} onChange={(e) => set("priority", e.target.value as Priority)}>
                <option value="low">low</option><option value="high">high (연구원 잡을 선점)</option>
              </select>
            </Field>
            <Field className="w-36">
              <Label htmlFor={f("runtime")}>최대 실행 시간(시간)</Label>
              <Input id={f("runtime")} type="number" inputMode="numeric" min={1} max={168} value={d.maxRuntimeHours} onChange={(e) => set("maxRuntimeHours", Number(e.target.value))} />
            </Field>
          </>
        ) : null}
        <Button type="submit" aria-busy={busy} disabled={busy || imageId === "" || noGpuMatch}>{busy ? "제출 중…" : "제출"}</Button>
      </div>

      {noGpuMatch ? (
        <p role="status" className="text-sm text-muted-foreground">이 조건을 만족하는 GPU 노드가 없습니다. GPU 장수나 VRAM 조건을 낮추세요.</p>
      ) : null}
      {classes === null ? <p className="text-sm text-muted-foreground">GPU 노드 정보를 읽지 못해 지금은 CPU 잡만 제출할 수 있습니다.</p> : null}
      {/* 연구원 화면에서는 위쪽 사용 설명으로 옮겼다. 관리자는 최대 실행 시간을 바꿀 수 있어 여기 남긴다. */}
      {mode === "admin" ? <p className="text-xs text-muted-foreground">
        CPU·메모리는 GPU 장수에 맞춰 플랫폼이 정합니다. 연구원 잡은 모두 같은 우선순위이며 다른 잡에 <strong>선점될 수 있습니다</strong> —
        선점되면 처음부터 다시 실행되므로 <code className="rounded-sm bg-muted px-1 font-mono">$RUN_DIR</code> 에 체크포인트를 저장하고 이어서 시작하게 짜 주세요.
        최대 실행 시간은 {d.maxRuntimeHours}시간(큐 대기 제외)입니다.
      </p> : null}
      <FormError className="rounded-md border border-destructive/40 p-3">{error}</FormError>
    </form>
  );
}
