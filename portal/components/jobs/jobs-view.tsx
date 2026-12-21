"use client";
import { useCallback, useEffect, useState } from "react";
import type { JobListResult, JobOptions, JobView } from "@/lib/jobs/types";
import type { ClusterSnapshot } from "@/lib/cluster/types";
import { JobForm, emptyDraft, type JobDraft } from "./job-form";
import { JobList } from "./job-list";
import { usePoll } from "./use-poll";
import { Notice } from "@/components/ui/form-message";
import { Skeleton } from "@/components/ui/skeleton";
import { SectionTitle } from "@/components/section-card";

const POLL_MS = 5_000;
const EXPIRY_WARN_DAYS = 14;
const LOAD_ERROR: Record<string, string> = {
  jobs_not_configured: "잡 기능이 설정되지 않았습니다. 서버에 K8S_JOBS_TOKEN 을 넣어 주세요.",
  cluster_not_configured: "클러스터 읽기 접근이 설정되지 않았습니다.",
  jobs_token_expired: "잡 토큰이 만료됐습니다. 관리자에게 토큰 갱신을 요청하세요.",
  cluster_unreachable: "클러스터에 연결할 수 없습니다.",
};

// manifest.ts 의 jobBaseName 과 같은 규칙. 그 모듈은 node:crypto 를 import 해 클라이언트 번들에 넣을 수 없다.
const baseName = (name: string) => name.replace(/-[0-9a-f]{5}$/, "");

export function JobsView({ mode }: { mode: "researcher" | "admin" }) {
  const [options, setOptions] = useState<JobOptions | null>(null);
  const [list, setList] = useState<JobListResult | null>(null);
  // 옵션(폼 설정)과 목록은 서로 다른 요청이다 — 하나를 합쳐 쓰면 목록 폴링이 성공할 때마다
  // 옵션 오류가 지워져, 제출 폼이 안 보이는데 화면에 아무 설명도 없는 상태가 된다.
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queue, setQueue] = useState<{ gpuUsed: number; gpuNominal: number; pending: number } | null>(null);
  const [draft, setDraft] = useState<{ value: JobDraft; version: number } | null>(null);

  useEffect(() => {
    (async () => {
      const r = await fetch("/api/jobs/options", { cache: "no-store" });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { setOptionsError(LOAD_ERROR[data?.error] ?? "잡 설정을 불러오지 못했습니다."); return; }
      setOptions(data);
      setDraft({ value: emptyDraft(data), version: 0 });
      if (data.team) {
        // 큐 요약(팀 큐 또는 관리자 큐 `admin-cq`)은 부가 정보다. 실패해도 화면은 산다. /api/cluster 는 무거워 한 번만 부른다.
        const c = await fetch("/api/cluster", { cache: "no-store" }).catch(() => null);
        if (c?.ok) {
          const snap = (await c.json()) as ClusterSnapshot;
          const q = snap.queues.find((x) => x.name === `${data.team}-cq`);
          if (q) {
            const gpu = q.resources.filter((x) => x.name === "nvidia.com/gpu");
            setQueue({ gpuUsed: gpu.reduce((n, x) => n + x.used, 0), gpuNominal: gpu.reduce((n, x) => n + x.nominal, 0), pending: q.pendingWorkloads });
          }
        }
      }
    })();
  }, []);

  const load = useCallback(async () => {
    const r = await fetch(mode === "admin" ? "/api/admin/jobs" : "/api/jobs", { cache: "no-store" }).catch(() => null);
    if (!r) { setError("잡 목록을 불러오지 못했습니다."); return; }
    const data = await r.json().catch(() => ({}));
    if (r.ok) { setList(data); setError(null); } else { setError(LOAD_ERROR[data?.error] ?? "잡 목록을 불러오지 못했습니다."); }
  }, [mode]);
  usePoll(load, POLL_MS);

  function clone(j: JobView) {
    if (!options) return;
    setDraft((prev) => ({
      version: (prev?.version ?? 0) + 1,
      value: { ...emptyDraft(options), name: baseName(j.name), repo: j.repo, ref: j.ref ?? "", command: j.command, gpus: j.gpus, imageId: j.imageId, vram: j.vram, priority: j.priority },
    }));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <div className="flex flex-col gap-4">
      {optionsError ? <Notice tone="error">{optionsError}</Notice> : null}
      {error ? <Notice tone="error">{error}</Notice> : null}
      {options ? (
        <div className="flex flex-wrap gap-x-6 gap-y-1 font-mono text-xs text-muted-foreground">
          {options.queue === "admin"
            ? <span>큐 <span className="text-foreground">{options.team}</span> (관리자 전용 · 빈 자원만 빌려 씀, 팀이 되찾으면 선점될 수 있음)</span>
            : <span>팀 <span className="text-foreground">{options.team ?? "미배정"}</span></span>}
          {/* 관리자 큐는 GPU 몫이 0 이라 "사용/몫" 이 1/0 처럼 보이면 안 된다 — 사용량만 보인다. */}
          {queue
            ? options.queue === "admin"
              ? <span>GPU 사용 <span className="text-foreground">{queue.gpuUsed}</span> · 대기 <span className="text-foreground">{queue.pending}</span></span>
              : <span>팀 GPU <span className="text-foreground">{queue.gpuUsed}/{queue.gpuNominal}</span> 사용 · 대기 <span className="text-foreground">{queue.pending}</span></span>
            : null}
        </div>
      ) : null}
      {options?.cordonedGpuNodes ? <Notice>GPU 노드 {options.cordonedGpuNodes}대가 현재 스케줄 중지 상태입니다. GPU 잡은 줄을 서지만 그 노드가 돌아올 때까지 실행되지 않을 수 있습니다.</Notice> : null}
      {options && options.tokenDaysRemaining !== null && options.tokenDaysRemaining <= EXPIRY_WARN_DAYS ? (
        <Notice tone={options.tokenDaysRemaining < 0 ? "error" : "info"}>{options.tokenDaysRemaining < 0 ? "잡 토큰이 만료됐습니다." : `잡 토큰 만료까지 ${options.tokenDaysRemaining}일 남았습니다.`}</Notice>
      ) : null}

      {/* 폼과 목록을 한 장의 카드로 묶는다(내 자원 화면과 같은 구성). 옵션을 읽는 동안은 폼 자리를 잡아 둔다. */}
      <div className="rounded-xl border border-border bg-card">
        {options && draft ? (
          mode === "researcher" && !options.team
            ? <p className="border-b border-border p-4 text-sm">팀이 배정되지 않아 잡을 제출할 수 없습니다. 관리자에게 팀 배정을 요청하세요.</p>
            : <JobForm key={draft.version} options={options} initial={draft.value} mode={mode} onSubmitted={load} />
        ) : !optionsError ? (
          <div className="grid gap-4 border-b border-border p-4 sm:p-5 md:grid-cols-2" aria-hidden>
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}
          </div>
        ) : null}

        <div className="px-4 pt-4 sm:px-5">
          <SectionTitle className="mb-0">{mode === "admin" ? "전체 잡" : "내 잡"}</SectionTitle>
        </div>
        {list?.degraded.length ? <Notice className="m-4">다음 팀의 잡을 읽지 못했습니다: {list.degraded.join(", ")}</Notice> : null}
        {list ? (
          <JobList jobs={list.jobs} showOwner={mode === "admin"} onClone={clone} onChanged={load} />
        ) : !error ? (
          <div className="flex flex-col gap-3 p-4" role="status" aria-label="잡 목록을 불러오는 중">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-8" />)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
