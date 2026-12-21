"use client";
import { useEffect, useState } from "react";
import type { ClusterSnapshot } from "@/lib/cluster/types";
import { formatCores, formatBytes } from "@/lib/cluster/format";
import { BYTE_RESOURCES } from "@/lib/cluster/queues";
import { formatCoresFine, formatBytesFine, formatClockTime } from "@/lib/cluster/live-format";
import { UsageBar } from "@/components/usage-bar";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "@/components/ui/form-message";
import { SectionTitle } from "@/components/section-card";
import { LiveDot } from "@/components/ui/live-dot";
import { formatKstMonthDayTime } from "@/lib/kst";
import type { NodeView } from "@/lib/cluster/types";

const POLL_MS = 5_000;

// 노드 연결 상태 글자. 카드 테두리의 깜빡임(globals.css .node-ok/.node-down)과 같은 사실을 글로도 말한다.
// null(Ready 조건 없음)은 끊김으로 뭉개지 않고 "상태 모름" 으로 둔다 — 판정 불가 ≠ 끊김.
function NodeConnection({ node }: { node: NodeView }) {
  if (node.ready === true) {
    return <span className="inline-flex items-center whitespace-nowrap font-mono text-xs text-muted-foreground"><LiveDot />연결됨</span>;
  }
  if (node.ready === false) {
    return (
      <span className="inline-flex items-center whitespace-nowrap font-mono text-xs text-destructive">
        <LiveDot />연결 끊김{node.readySince ? ` · ${formatKstMonthDayTime(node.readySince)}부터` : ""}
      </span>
    );
  }
  return <span className="whitespace-nowrap font-mono text-xs text-muted-foreground">상태 모름</span>;
}
// 90일 토큰이라 2주 전부터 알린다 — 사람이 알아채고 조치할 시간을 남긴다.
const EXPIRY_WARN_DAYS = 14;

const ERROR_TEXT: Record<string, string> = {
  cluster_not_configured: "클러스터 접근이 설정되지 않았습니다. 서버에 K8S_API_URL·K8S_TOKEN·K8S_CA_CERT 를 넣어주세요.",
  cluster_token_expired: "클러스터 토큰이 만료됐습니다. 관리자에게 토큰 갱신을 요청하세요.",
  cluster_unreachable: "클러스터에 연결할 수 없습니다.",
};

export function ClusterView() {
  const [snap, setSnap] = useState<ClusterSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    // setInterval 이 아니라 "완료 후 예약" 체인을 쓴다 — 이전 요청이 안 끝났는데 다음 요청이
    // 겹치는 걸 막고(pods 전수 LIST 는 무겁다), 탭이 숨겨져 있으면 폴링 자체를 쉰다.
    function scheduleNext() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (!alive) return;
      if (document.visibilityState === "hidden") return; // visibilitychange 에서 다시 깨운다
      timer = setTimeout(load, POLL_MS);
    }

    async function load() {
      if (inFlight) return;
      inFlight = true;
      try {
        // cache:"no-store" 를 명시한다. 라우트도 같은 헤더를 내보내지만(app/api/cluster/route.ts)
        // 두 겹으로 막는다 — 한쪽만 있으면 나중에 다른 한쪽을 건드릴 때 조용히 캐시가 살아난다.
        const r = await fetch("/api/cluster", { cache: "no-store" });
        if (!alive) return;
        if (r.ok) {
          const data = await r.json();
          if (!alive) return;
          setSnap(data);
          setError(null);
        } else {
          const body = await r.json().catch(() => ({}));
          if (!alive) return;
          setError(ERROR_TEXT[body?.error] ?? "클러스터 정보를 불러오지 못했습니다.");
        }
      } catch {
        if (alive) setError("클러스터 정보를 불러오지 못했습니다.");
      } finally {
        inFlight = false;
        scheduleNext();
      }
    }

    function onVisibilityChange() {
      if (!alive) return;
      if (document.visibilityState === "hidden") {
        if (timer) { clearTimeout(timer); timer = null; }
      } else if (!timer) {
        void load();
      }
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    void load();

    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  // 오류가 나도 폴링은 계속된다 — 다음 요청이 성공하면 이 안내는 저절로 사라진다.
  if (error) return <Notice tone="error">{error} 5초마다 다시 시도합니다.</Notice>;
  if (!snap) return <ClusterSkeleton />;

  const gpuNodes = snap.nodes.filter((n) => n.gpu.allocatable > 0);

  return (
    <div className="space-y-10">
      {/* 이 화면의 숫자는 유휴 클러스터에서 몇 분씩 한 글자도 안 바뀐다 — 요청량은 파드가
          뜨고 죽을 때만 움직이고, 실사용은 metrics-server 가 15초 해상도로 주는 평균이다.
          그래서 "살아 있지만 안 변하는 것"과 "멈춘 것"을 구분할 근거가 화면에 필요하다.
          수집 시각은 매번 반드시 바뀌므로 그 근거가 된다. */}
      <p className="font-mono text-xs text-muted-foreground">
        <time dateTime={snap.collectedAt}>{formatClockTime(snap.collectedAt)}</time> 기준 · {POLL_MS / 1000}초마다 갱신
      </p>

      {snap.degraded.length > 0 && (
        <p role="status" className="font-mono text-xs text-muted-foreground">
          일부 정보를 읽지 못했습니다: {snap.degraded.join(", ")}
        </p>
      )}

      {/* 클러스터 읽기 토큰은 90일 만료이고 자동 갱신이 불가능하다(spec §4). 만료되면 이 화면이
          죽으므로 터지기 전에 보여준다. 문서의 날짜는 갱신을 잊으면 낡지만 토큰의 exp 는 낡지 않는다.
          null 이면 아무것도 띄우지 않는다 — 만료일을 모르는 것과 여유가 있는 것은 다르다. */}
      {snap.tokenDaysRemaining !== null && snap.tokenDaysRemaining <= EXPIRY_WARN_DAYS && (
        <p role="alert" className="font-mono text-xs text-destructive">
          {snap.tokenDaysRemaining < 0
            ? "클러스터 읽기 토큰이 만료됐습니다."
            : `클러스터 읽기 토큰 만료까지 ${snap.tokenDaysRemaining}일 남았습니다.`}
          {" "}갱신하지 않으면 이 화면이 멈춥니다.
        </p>
      )}

      <section>
        <SectionTitle className="mb-4">노드</SectionTitle>
        <div className="enter-stagger grid gap-4 md:grid-cols-2">
          {snap.nodes.map((n) => (
            <article
              key={n.name}
              aria-label={`노드 ${n.name}, ${n.ready === true ? "연결됨" : n.ready === false ? "연결 끊김" : "연결 상태 모름"}`}
              className={`min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5 ${n.ready === true ? "node-ok" : n.ready === false ? "node-down" : ""}`}
            >
              <div className="mb-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold" title={n.name}>{n.name}</h3>
                  <NodeConnection node={n} />
                </div>
                {n.gpuClass && <Badge variant="outline">{n.gpuClass}</Badge>}
                {n.managementPlane && <Badge variant="outline" className="whitespace-nowrap">관리 서버 · 할당 안 함</Badge>}
              </div>
              {/* 남은 CPU·메모리가 "쓸 수 있는 여유" 로 읽히지 않게 한다. 막대는 남긴다 — 관리 평면의 부하는 관리자가 볼 값이다. */}
              {n.managementPlane && (
                <p className="mb-3 text-xs text-muted-foreground">
                  포털·데이터베이스·Coder 가 도는 관리 서버입니다. 워크스페이스·배치 잡은 여기에 뜨지 않으니 남은 자원은 여유로 보지 마세요.
                </p>
              )}
              {/* 노드 카드만 정밀 포매터를 쓴다. 아래 큐 테이블과 점유 목록은 기존 포매터를
                  그대로 둔다 — 쿼터는 상수라 자릿수를 늘려 봐야 잡음만 는다. */}
              <UsageBar label="CPU" requested={n.cpu.requested} used={n.cpu.used} total={n.cpu.allocatable} format={formatCoresFine} />
              <UsageBar label="MEM" requested={n.memory.requested} used={n.memory.used} total={n.memory.allocatable} format={formatBytesFine} />
              {/* GPU 는 정수 개수라 정밀도가 의미 없다 — 기존 포매터를 그대로 쓴다. */}
              {n.gpu.allocatable > 0 && (
                <UsageBar label="GPU" requested={n.gpu.requested} used={null} total={n.gpu.allocatable} format={formatCores} />
              )}
            </article>
          ))}
        </div>
        {gpuNodes.length === 0 && <p className="mt-3 text-sm text-muted-foreground">GPU 노드 없음 — 워크스테이션 도입 전입니다.</p>}
      </section>

      {/* CRD 부재 등으로 "판정 불가"라 degraded 에 "queues" 가 찍힌 경우에만 섹션을 숨긴다.
          자원을 정상적으로 읽었는데 큐가 0개인 것("없음")과는 다른 상태라서 구분한다 —
          used:null 을 0 과 다르게 다루는 것과 같은 이유("판정 불가 ≠ 없음")다. */}
      {!snap.degraded.includes("queues") && (
        <section>
          <SectionTitle className="mb-4">팀 쿼터</SectionTitle>
          <div className="rounded-xl border border-border bg-card">
            {snap.queues.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">설정된 큐가 없습니다. 배치 잡 쿼터는 관리자가 설정합니다.</p>
            ) : (
              <Table stack>
                <TableHeader>
                  <TableRow>{["큐", "자원", "플레이버", "사용", "기준", "차용", "대기"].map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow>
                </TableHeader>
                <TableBody>
                  {snap.queues.flatMap((q) => q.resources.map((r, i) => (
                    <TableRow key={`${q.name}-${r.flavor}-${r.name}`}>
                      <TableCell className="whitespace-nowrap text-sm">{q.name}</TableCell>
                      <TableCell data-label="자원" className="whitespace-nowrap font-mono text-xs">{r.name}</TableCell>
                      {/* 자원 이름(nvidia.com/gpu)만으로는 mig-24g/a5000-24g 두 플레이버가
                          구분되지 않는다(실측: 두 행이 똑같이 읽힘) — 별도 컬럼으로 밝힌다. */}
                      <TableCell data-label="플레이버" className="whitespace-nowrap font-mono text-xs text-muted-foreground">{r.flavor}</TableCell>
                      <TableCell data-label="사용" className="whitespace-nowrap font-mono text-xs">{BYTE_RESOURCES.has(r.name) ? formatBytes(r.used) : formatCores(r.used)}</TableCell>
                      <TableCell data-label="기준" className="whitespace-nowrap font-mono text-xs">{BYTE_RESOURCES.has(r.name) ? formatBytes(r.nominal) : formatCores(r.nominal)}</TableCell>
                      <TableCell data-label="차용" className="whitespace-nowrap font-mono text-xs">{r.borrowed ? (BYTE_RESOURCES.has(r.name) ? formatBytes(r.borrowed) : formatCores(r.borrowed)) : "—"}</TableCell>
                      {/* pendingWorkloads 는 큐 단위 값이다 — 자원 행마다 반복해 그리면 대기 1건이
                          destructive 배지 여러 개로 번져 DESIGN.md 의 "상시 채도색 1개 이하" 예산을
                          넘는다. 큐의 첫 행에만 rowSpan 으로 한 번 그린다. */}
                      {i === 0 && (
                        <TableCell data-label="대기" rowSpan={q.resources.length}>
                          {q.pendingWorkloads > 0 ? <Badge variant="destructive" aria-label={`대기 ${q.pendingWorkloads}건`}>{q.pendingWorkloads}</Badge> : <span className="font-mono text-xs text-muted-foreground">0</span>}
                        </TableCell>
                      )}
                    </TableRow>
                  )))}
                </TableBody>
              </Table>
            )}
          </div>
        </section>
      )}

      <section>
        <SectionTitle className="mb-4">점유 중</SectionTitle>
        <div className="rounded-xl border border-border bg-card">
          {snap.consumers.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">점유 중인 워크스페이스나 잡이 없습니다. 지금은 자리가 비어 있습니다.</p>
          ) : (
            <Table stack>
              <TableHeader>
                <TableRow>{["소유자", "이름", "종류", "CPU", "메모리", "GPU", "상태"].map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow>
              </TableHeader>
              <TableBody>
                {snap.consumers.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="whitespace-nowrap text-sm">{c.owner ?? <span className="text-muted-foreground">(알 수 없음)</span>}</TableCell>
                    <TableCell data-label="이름" className="text-sm">{c.name}</TableCell>
                    <TableCell data-label="종류" className="whitespace-nowrap font-mono text-xs text-muted-foreground">{c.kind}</TableCell>
                    <TableCell data-label="CPU" className="whitespace-nowrap font-mono text-xs">{formatCores(c.cpu)}</TableCell>
                    <TableCell data-label="메모리" className="whitespace-nowrap font-mono text-xs">{formatBytes(c.memory)}</TableCell>
                    <TableCell data-label="GPU" className="whitespace-nowrap font-mono text-xs">{c.gpu || "—"}</TableCell>
                    <TableCell data-label="상태"><Badge variant="outline">{c.status}</Badge></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </section>
    </div>
  );
}

// 첫 응답 전 자리 잡기. 실제 화면과 같은 순서(수집 시각 → 노드 카드 두 장 → 표)로 두어 응답이 와도 레이아웃이 튀지 않는다.
function ClusterSkeleton() {
  return (
    <div className="space-y-10" aria-busy="true">
      <p role="status" className="sr-only">클러스터 정보를 불러오는 중</p>
      <Skeleton className="h-4 w-48" />
      <div className="grid gap-4 md:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="rounded-xl border border-border bg-card p-4 sm:p-5">
            <Skeleton className="mb-4 h-4 w-32" />
            {[0, 1, 2].map((j) => (
              <div key={j} className="mb-3">
                <Skeleton className="mb-1.5 h-3 w-full" />
                <Skeleton className="h-2 w-full rounded-full" />
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-border bg-card p-4">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="mb-3 h-4 w-full last:mb-0" />)}
      </div>
    </div>
  );
}
