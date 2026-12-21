"use client";
import { useState } from "react";
import { LOG_CONTAINERS, type JobView, type LogContainer } from "@/lib/jobs/types";
import { Badge } from "@/components/ui/badge";
import { LiveDot } from "@/components/ui/live-dot";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/form-message";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatKstDateTime } from "@/lib/kst";


const PHASE_LABEL: Record<string, string> = {
  queued: "줄 서는 중", requeued: "선점되어 다시 줄 섬", waiting_node: "자리 기다리는 중", preparing: "준비 중",
  running: "실행 중", succeeded: "완료", failed: "실패", unknown: "알 수 없음",
};
const FAILURE_LABEL: Record<string, string> = { oom: "메모리 부족", deadline: "시간 초과", clone: "코드 받기 실패", exit: "비정상 종료", evicted: "퇴출됨" };
const LOG_REASON: Record<string, string> = {
  no_pod: "아직 파드가 없거나 이미 정리됐습니다.",
  container_not_started: "컨테이너가 아직 시작되지 않았습니다.",
  log_unavailable: "파드를 정리하기 전에 로그를 읽지 못했습니다. 결과는 /shared 에 쓴 파일로 확인하세요.",
};

function elapsed(from: string | null, to: string | null): string {
  if (!from) return "—";
  const ms = (to ? Date.parse(to) : Date.now()) - Date.parse(from);
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const m = Math.floor(ms / 60_000);
  return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

interface LogState { container: LogContainer; lines: string[] | null; note: string | null; truncated?: boolean; loading: boolean }

export function JobList({ jobs, showOwner, onClone, onChanged }: {
  jobs: JobView[]; showOwner: boolean; onClone: (j: JobView) => void; onChanged: () => void;
}) {
  const [logs, setLogs] = useState<Record<string, LogState>>({});
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = (j: JobView) => `${j.namespace}/${j.name}`;

  async function loadLogs(j: JobView, container: LogContainer) {
    setLogs((s) => ({ ...s, [key(j)]: { container, lines: s[key(j)]?.lines ?? null, note: null, loading: true } }));
    const r = await fetch(`/api/jobs/${j.namespace}/${j.name}/logs?container=${container}`, { cache: "no-store" });
    const data = await r.json().catch(() => ({}));
    setLogs((s) => ({
      ...s,
      [key(j)]: r.ok
        ? Array.isArray(data.lines) && data.lines.length === 0
          // 빈 상자만 그리면 "아직 불러오는 중"과 구분되지 않는다(예: 일반 저장소의 uv-install 은 아무것도 찍지 않는다).
          ? { container, lines: null, note: `${container} 컨테이너가 아무것도 출력하지 않았습니다.`, loading: false }
          : { container, lines: data.lines, note: data.reason ? LOG_REASON[data.reason] ?? data.reason : null, truncated: data.truncated === true, loading: false }
        : { container, lines: null, note: "로그를 불러오지 못했습니다.", loading: false },
    }));
  }

  async function cancel(j: JobView) {
    setError(null);
    const r = await fetch(`/api/jobs/${j.namespace}/${j.name}`, { method: "DELETE" });
    if (!r.ok) setError("취소하지 못했습니다.");
    setConfirming(null);
    onChanged();
  }

  if (jobs.length === 0) return <p className="p-4 text-sm text-muted-foreground">아직 잡이 없습니다. 위 양식에 저장소와 명령을 적고 제출하면 여기에 상태가 나타납니다.</p>;

  return (
    <div>
      {error ? <Notice tone="error" className="m-4">{error}</Notice> : null}
      <Table stack>
        <TableHeader>
          <TableRow>
            <TableHead>이름</TableHead>{showOwner ? <TableHead>소유자</TableHead> : null}
            <TableHead>상태</TableHead><TableHead>GPU</TableHead><TableHead>ref</TableHead>
            <TableHead>제출</TableHead><TableHead>실행 시간</TableHead><TableHead>조작</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {jobs.map((j) => {
            const k = key(j);
            const log = logs[k];
            const finished = j.status.phase === "succeeded" || j.status.phase === "failed";
            return [
              <TableRow key={k}>
                <TableCell className="font-mono text-xs"><span className="break-all text-foreground">{j.name}</span><div className="whitespace-nowrap text-muted-foreground">{j.namespace}{j.priority === "high" ? " · high" : ""}</div></TableCell>
                {showOwner ? <TableCell data-label="소유자" className="whitespace-nowrap font-mono text-xs">{j.ownerEmail ?? "—"}</TableCell> : null}
                <TableCell data-label="상태">
                  {/* key 를 상태로 둬서 상태가 바뀔 때만 짧게 겹쳐 바뀐다. 실행·준비 중이면 점이 숨 쉰다. */}
                  <Badge key={`${j.status.phase}-${j.status.failure ?? ""}`} variant={j.status.phase === "running" ? "default" : "outline"} className="swap-in">
                    {j.status.phase === "running" || j.status.phase === "preparing" ? <LiveDot /> : null}
                    {PHASE_LABEL[j.status.phase]}{j.status.failure ? ` · ${FAILURE_LABEL[j.status.failure]}` : ""}
                  </Badge>
                  {j.status.preemptions > 0 ? <div className="mt-1 text-xs text-muted-foreground">선점 {j.status.preemptions}회</div> : null}
                  {/* 순번은 기다리는 잡에만 붙는다. 못 읽었으면 아무 것도 보여주지 않는다 —
                      "1번째" 로 추측해 보여주면 곧 시작할 것처럼 읽힌다. 예상 시간은 만들지 않는다. */}
                  {j.queuePosition ? (
                    <div className="mt-1 font-mono text-xs">
                      대기 {j.queuePosition.position + 1}번째
                      {j.queuePosition.pending > 1 ? ` / ${j.queuePosition.pending}개 대기 중` : ""}
                    </div>
                  ) : null}
                  {j.status.reason ? <div className="mt-1 max-w-[320px] text-xs text-muted-foreground">{j.status.reason}</div> : null}
                </TableCell>
                <TableCell data-label="GPU" className="whitespace-nowrap font-mono text-xs">{j.gpus === 0 ? "없음" : `${j.gpus}장${j.status.gpuClass ? ` · ${j.status.gpuClass}` : ""}`}</TableCell>
                <TableCell data-label="ref" className="whitespace-nowrap font-mono text-xs">{j.ref ?? "기본"}</TableCell>
                <TableCell data-label="제출" className="whitespace-nowrap font-mono text-xs">{j.createdAt ? formatKstDateTime(j.createdAt) : "—"}</TableCell>
                <TableCell data-label="실행 시간" className="whitespace-nowrap font-mono text-xs">{elapsed(j.status.startedAt, j.status.finishedAt)}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" aria-expanded={Boolean(log)} aria-controls={`${k}-log`} aria-label={`${log ? "로그 닫기" : "로그"} ${j.name}`}
                      onClick={() => (log ? setLogs(({ [k]: _drop, ...rest }) => rest) : loadLogs(j, "main"))}>{log ? "로그 닫기" : "로그"}</Button>
                    <Button variant="outline" size="sm" aria-label={`복제 ${j.name}`} onClick={() => onClone(j)}>복제</Button>
                    {/* 끝난 잡은 같은 DELETE 경로를 "삭제"로 부른다 — 안 그러면 TTL(7일)까지 목록에서 지울 방법이 없다. */}
                    {/* 두 번 눌러 확인하는 버튼 — 확인 단계에서는 잉크 채움으로 바꿔 "한 번 더 누르면 실행된다" 를 드러낸다(색은 쓰지 않는다). */}
                    {confirming === k
                      ? <>
                          <Button size="sm" aria-label={`${finished ? "정말 삭제" : "정말 취소"} ${j.name}`} onClick={() => cancel(j)}>{finished ? "정말 삭제" : "정말 취소"}</Button>
                          <Button variant="ghost" size="sm" aria-label={`그대로 두기 ${j.name}`} onClick={() => setConfirming(null)}>그대로 두기</Button>
                        </>
                      : <Button variant="outline" size="sm" aria-label={`${finished ? "삭제" : "취소"} ${j.name}`} onClick={() => setConfirming(k)}>{finished ? "삭제" : "취소"}</Button>}
                  </div>
                </TableCell>
              </TableRow>,
              log ? (
                <TableRow key={`${k}-log`}>
                  <TableCell colSpan={showOwner ? 8 : 7} id={`${k}-log`} className="reveal">
                    <div className="mb-2 flex flex-wrap items-center gap-4 font-mono text-xs uppercase tracking-[1.4px]" role="group" aria-label={`${j.name} 로그 컨테이너`}>
                      {LOG_CONTAINERS.map((c) => (
                        <button key={c} type="button" className="link-nav py-1" aria-pressed={log.container === c} aria-current={log.container === c ? "true" : undefined} onClick={() => loadLogs(j, c)}>{c}</button>
                      ))}
                      <button type="button" className="link-nav ml-auto py-1" disabled={log.loading} aria-busy={log.loading} onClick={() => loadLogs(j, log.container)}>{log.loading ? "불러오는 중…" : "새로고침"}</button>
                    </div>
                    {log.note ? <p role="status" className="text-sm text-muted-foreground">{log.note}</p> : null}
                    {log.lines && log.truncated ? (
                      <p className="mb-2 text-sm text-muted-foreground">로그가 너무 길어 가장 최근 {log.lines.length}줄만 보여 줍니다. 앞부분은 생략됐습니다.</p>
                    ) : null}
                    {log.lines ? (
                      // 키보드로도 스크롤할 수 있게 포커스를 받는 영역으로 두고, 화면 읽기 프로그램이 무엇의 로그인지 알게 이름을 붙인다.
                      <pre tabIndex={0} role="region" aria-label={`${j.name} ${log.container} 로그`} aria-busy={log.loading}
                        className="max-h-[420px] overflow-auto whitespace-pre rounded-md border border-border bg-muted/60 p-3 font-mono text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">{log.lines.join("\n")}</pre>
                    ) : null}
                  </TableCell>
                </TableRow>
              ) : null,
            ];
          })}
        </TableBody>
      </Table>
    </div>
  );
}
