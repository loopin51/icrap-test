"use client";
import { Fragment, useEffect, useState } from "react";
import type { WorkspaceView, TemplateOption } from "@/lib/workspaces";
import { TRANSITIONAL, hasPendingTransition, statusBadgeVariant, isWaiting, waitBadgeLabel, isDeletable, countsTowardLimit, showsUpdateOnStartHint, UPDATE_ON_START_HINT } from "@/lib/workspaces";
import { specRows, specSummary } from "@/lib/template-spec";
import { resolveEnvironment } from "@/lib/template-environment";
import { reclaimPhase } from "@/lib/admin/reclaim-shared";
import { ReclaimBanner } from "@/components/reclaim-banner";
import { ConfirmInput } from "@/components/admin/confirm-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Label } from "@/components/ui/label";
import { FormError } from "@/components/ui/form-message";
import { ExternalLink, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { LiveDot } from "@/components/ui/live-dot";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const POLL_MS = 3_000;
// 자리 대기(GPU 사용 중 등)는 몇 분~몇 시간 갈 수 있다 — 전이보다 느리게 다시 읽되, 자리가 나면 저절로 바뀌게 한다.
const WAIT_POLL_MS = 10_000;
const POLL_GRACE_MS = 30_000;

// limit: 만들 수 있는 최대 개수(관리자는 null = 제한 없음). 서버가 같은 값으로 다시 막는다(app/api/workspaces).
export function WorkspaceList({ initial, templates, templatesError = false, sharedDir = null, limit = null }: { initial: WorkspaceView[]; templates: TemplateOption[]; templatesError?: boolean; sharedDir?: string | null; limit?: number | null }) {
  const [items, setItems] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  // 고른 환경(작업 이미지). 선택지는 고른 템플릿의 것이고, 템플릿을 바꿔도 같은 값이 있으면 유지한다.
  const [wantedEnvironment, setWantedEnvironment] = useState<string | null>(null);
  const environments = templates.find((t) => t.id === templateId)?.environments ?? null;
  const environment = resolveEnvironment(environments, wantedEnvironment);
  const [name, setName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  // 좁은 화면에서 만들기 폼(환경·템플릿 카드 열 장 남짓)이 목록을 2,000px 아래로 밀어냈다. 워크스페이스가 있으면 접어 두고 목록을 먼저 보인다.
  // 넓은 화면은 늘 펼쳐 둔다(sm:flex).
  const [createOpen, setCreateOpen] = useState(initial.length === 0);
  const used = items.filter(countsTowardLimit).length;
  const atLimit = limit !== null && used >= limit;
  // 조작 직후에는 Coder 가 아직 이전 상태를 보고할 수 있어(빌드 잡이 큐에 들어가기 전)
  // 전이 상태만 보고 폴링하면 갱신이 시작되지 않는다 → 짧은 유예 창 동안 강제로 돈다.
  const [pollUntil, setPollUntil] = useState(0);
  const [tick, setTick] = useState(0);

  // 빌드는 비동기라 사용자가 새로고침하지 않으면 starting/stopping 에서 멈춰 보인다.
  // 전이가 끝나면 스스로 멈춘다.
  useEffect(() => {
    const transitioning = hasPendingTransition(items) || Date.now() < pollUntil;
    if (!transitioning && !items.some(isWaiting)) return;
    const timer = setTimeout(async () => {
      await refresh();
      setTick((n) => n + 1);
    }, transitioning ? POLL_MS : WAIT_POLL_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, tick, pollUntil]);

  async function refresh() {
    const r = await fetch("/api/workspaces");
    if (r.ok) setItems((await r.json()).workspaces);
  }

  async function transition(id: string, t: "start" | "stop") {
    setBusy(id);
    setPollUntil(Date.now() + POLL_GRACE_MS);
    await fetch(`/api/workspaces/${id}/transition`, { method: "POST", body: JSON.stringify({ transition: t }) });
    await refresh();
    setBusy(null);
  }

  async function remove(id: string) {
    setBusy(id);
    setRowError(null);
    setPollUntil(Date.now() + POLL_GRACE_MS);
    const r = await fetch(`/api/workspaces/${id}`, { method: "DELETE" });
    if (!r.ok) setRowError((await r.json().catch(() => ({})))?.detail ?? "삭제하지 못했습니다.");
    setConfirming(null);
    await refresh();
    setBusy(null);
  }

  async function create() {
    if (!templateId || !name) return;
    setBusy("__create__");
    setCreateError(null);
    const r = await fetch("/api/workspaces", { method: "POST", body: JSON.stringify(environment ? { templateId, name, environment } : { templateId, name }) });
    if (r.ok) { setName(""); setCreateOpen(false); setPollUntil(Date.now() + POLL_GRACE_MS); await refresh(); }
    else { setCreateError((await r.json().catch(() => ({})))?.detail ?? "생성 실패"); }
    setBusy(null);
  }

  // 시작·정지·삭제 단추. 넓은 화면의 표와 좁은 화면의 카드가 같이 쓴다(size 만 다르다).
  function controls(w: WorkspaceView, size: "sm" | "default") {
    return (
      <>
        {w.status === "running"
          ? <Button variant="outline" size={size} disabled={busy === w.id} aria-busy={busy === w.id} aria-label={`${w.name} 정지`} onClick={() => transition(w.id, "stop")}>정지</Button>
          : TRANSITIONAL.includes(w.status)
            ? <Button variant="outline" size={size} disabled aria-label={`${w.name} 진행 중`}>진행 중…</Button>
            : <Button variant="outline" size={size} disabled={busy === w.id} aria-busy={busy === w.id} aria-label={`${w.name} 시작`} onClick={() => transition(w.id, "start")}>시작</Button>}
        {isDeletable(w)
          ? <Button variant="outline" size={size} disabled={busy === w.id}
              aria-label={confirming === w.id ? `${w.name} 삭제 취소` : `${w.name} 삭제`} aria-expanded={confirming === w.id}
              onClick={() => setConfirming(confirming === w.id ? null : w.id)}>{confirming === w.id ? "취소" : "삭제"}</Button>
          : null}
      </>
    );
  }

  function note(w: WorkspaceView) {
    return (
      <>
        {showsUpdateOnStartHint(w) ? (
          <span className="block text-xs text-muted-foreground">{UPDATE_ON_START_HINT}</span>
        ) : null}
        {isWaiting(w) ? (
          <span className="block text-xs text-muted-foreground">
            {w.wait?.text ?? (w.agent === "down"
              ? "응답이 없습니다. 정지했다가 다시 시작해 보세요."
              : "시작하는 중입니다.")}
          </span>
        ) : null}
      </>
    );
  }

  function badges(w: WorkspaceView) {
    return (
      <>
        {isWaiting(w)
          // 빌드는 running 이지만 아직 쓸 수 없다. 색은 쓰지 않는다 — 스스로 풀리는 대기가 대부분이다.
          // key 를 상태로 둬서 상태가 바뀔 때만 다시 붙어 짧게 겹쳐 바뀐다(폴링마다 움직이지 않는다).
          ? <Badge key={`wait-${waitBadgeLabel(w)}`} variant="outline" className="swap-in"><LiveDot />{waitBadgeLabel(w)}</Badge>
          : <Badge key={w.status} variant={statusBadgeVariant(w.status)} className="swap-in">{TRANSITIONAL.includes(w.status) ? <LiveDot /> : null}{w.status}</Badge>}
        {w.reclaim ? (
          <Badge variant="destructive" className="ml-2 mt-1 sm:mt-0">
            {reclaimPhase(w.reclaim.deadline).phase === "due" ? "회수 기한 지남" : `회수 예정 D-${reclaimPhase(w.reclaim.deadline).daysLeft}`}
          </Badge>
        ) : null}
      </>
    );
  }

  function confirmDelete(w: WorkspaceView) {
    return (
      <ConfirmInput expected={w.name} label="이 워크스페이스를 삭제합니다."
        hint="홈·/data 가 함께 삭제되며 되돌릴 수 없습니다. 남길 것은 먼저 /shared 나 git 으로 옮기세요."
        busy={busy === w.id} onConfirm={() => remove(w.id)} />
    );
  }

  return (
    <div>
      <ReclaimBanner items={items} sharedDir={sharedDir} />
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 sm:hidden">
        <h2 className="text-sm font-semibold">
          내 워크스페이스 <span className="ml-1 font-mono text-xs font-normal text-muted-foreground">{items.length}개</span>
        </h2>
        <Button variant={createOpen ? "outline" : "default"} size="sm" aria-expanded={createOpen} aria-controls="workspace-create" onClick={() => setCreateOpen((v) => !v)}>
          {createOpen ? "만들기 닫기" : <><Plus aria-hidden />새로 만들기</>}
        </Button>
      </div>
      <div id="workspace-create" className={cn("flex flex-col gap-6 border-b border-border p-4 sm:flex sm:p-5", !createOpen && "hidden")}>
        {environments ? (
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 font-mono text-xs uppercase tracking-[1.4px] text-muted-foreground">환경</legend>
            <div role="radiogroup" aria-label="환경" aria-describedby="environment-hint" className="enter-stagger grid gap-3 sm:grid-cols-2">
              {environments.choices.map((c) => {
                const selected = c.value === environment;
                return (
                  <label
                    key={c.value}
                    className={`group min-w-0 cursor-pointer rounded-lg bg-card p-3 transition-colors sm:p-4 ${
                      selected
                        ? "border-2 border-foreground"
                        : "border-2 border-border hover:border-foreground"
                    } has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background`}
                  >
                    <input
                      type="radio"
                      name="environment"
                      value={c.value}
                      checked={selected}
                      onChange={() => setWantedEnvironment(c.value)}
                      className="sr-only"
                    />
                    <div className={cn("flex items-baseline gap-2", selected ? "mb-2" : "sm:mb-2")}>
                      <span aria-hidden className="font-mono text-xs text-muted-foreground">
                        {selected ? <span key="on" className="stamp">[■]</span> : "[ ]"}
                      </span>
                      <span className={`text-sm ${selected ? "font-semibold text-foreground" : "text-muted-foreground"} marker`}>
                        {c.label}
                      </span>
                    </div>
                    {/* 설명은 Coder 템플릿 옵션에서 온다. "pvpython·pvbatch" 처럼 공백 없는 긴 줄이 있어 아무 데서나 줄을 바꾼다(375 폭에서 70px 넘쳤다). */}
                    {/* 좁은 화면은 고른 환경의 설명만 펼친다. */}
                    {c.description ? <p className={cn("font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]", !selected && "hidden sm:block")}>{c.description}</p> : null}
                  </label>
                );
              })}
            </div>
            <p id="environment-hint" className="font-mono text-xs uppercase tracking-[1.2px] text-muted-foreground">만든 뒤에는 바꿀 수 없습니다</p>
          </fieldset>
        ) : null}
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-2 font-mono text-xs uppercase tracking-[1.4px] text-muted-foreground">템플릿</legend>
          {templatesError ? (
            <p role="alert" className="text-sm text-destructive">템플릿 목록을 불러오지 못했습니다. 새 워크스페이스는 페이지를 새로고침한 뒤에 만들 수 있습니다. 아래 목록의 정지·삭제는 그대로 쓸 수 있습니다.</p>
          ) : templates.length === 0 ? (
            <p className="text-sm text-muted-foreground">사용할 수 있는 템플릿이 없습니다. 관리자에게 문의하세요.</p>
          ) : (
            <div role="radiogroup" aria-label="템플릿" className="enter-stagger grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {templates.map((t) => {
                const rows = specRows(t.spec);
                const summary = specSummary(t.spec);
                const selected = t.id === templateId;
                return (
                  <label
                    key={t.id}
                    className={`group cursor-pointer rounded-lg bg-card p-3 transition-colors sm:p-4 ${
                      selected
                        ? "border-2 border-foreground"
                        : "border-2 border-border hover:border-foreground"
                    } has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background`}
                  >
                    <input
                      type="radio"
                      name="template"
                      value={t.id}
                      checked={selected}
                      onChange={() => setTemplateId(t.id)}
                      className="sr-only"
                    />
                    <div className={cn("flex items-baseline gap-2", selected ? "mb-3" : "mb-1 sm:mb-3")}>
                      <span aria-hidden className="font-mono text-xs text-muted-foreground">
                        {selected ? <span key="on" className="stamp">[■]</span> : "[ ]"}
                      </span>
                      <span className={`text-sm ${selected ? "font-semibold text-foreground" : "text-muted-foreground"} marker`}>
                        {t.displayName || t.name}
                      </span>
                    </div>
                    {rows === null ? (
                      <p className="font-mono text-xs text-muted-foreground">스펙 정보 없음</p>
                    ) : (
                      <>
                        {/* 좁은 화면은 고르지 않은 카드를 한 줄 요약으로 접는다 — 열 장이 각 130px 씩 쌓여 목록을 밀어냈다. */}
                        {/* 조각("A5000 24GB × 1")마다 줄바꿈을 막아 "× 1" 만 홀로 떨어지지 않게 한다. */}
                        {!selected && summary ? (
                          <p className="pl-[calc(3ch+0.5rem)] font-mono text-xs text-muted-foreground sm:hidden">
                            {summary.split(" · ").map((part, n) => <Fragment key={n}>{n > 0 ? " · " : null}<span className="whitespace-nowrap">{part}</span></Fragment>)}
                          </p>
                        ) : null}
                        <dl className={cn("grid-cols-[auto_1fr] gap-x-3 gap-y-1", selected ? "grid" : "hidden sm:grid")}>
                          {rows.map((r) => (
                            <div key={r.label} className="contents">
                              <dt className="font-mono text-xs text-muted-foreground">{r.label}</dt>
                              <dd className="font-mono text-xs text-foreground">{r.value}</dd>
                            </div>
                          ))}
                        </dl>
                        <p className={cn("mt-2 font-mono text-xs uppercase tracking-[1.2px] text-muted-foreground", !selected && "hidden sm:block")}>보장 – 최대</p>
                      </>
                    )}
                  </label>
                );
              })}
            </div>
          )}
        </fieldset>

        {/* Enter 로도 만들 수 있게 form 으로 감싼다. 동작은 버튼과 같은 create() 다. */}
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => { e.preventDefault(); if (!(busy === "__create__" || !templateId || !name || atLimit)) void create(); }}
        >
          <Field>
            <Label htmlFor="workspace-name">이름</Label>
            <Input
              id="workspace-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="my-workspace"
              autoComplete="off"
              spellCheck={false}
              className="w-full sm:w-56"
              aria-invalid={createError ? true : undefined}
              aria-describedby={[limit !== null ? "workspace-limit" : null, createError ? "workspace-create-error" : null].filter(Boolean).join(" ") || undefined}
            />
          </Field>
          <Button type="submit" disabled={busy === "__create__" || !templateId || !name || atLimit} aria-busy={busy === "__create__"}>
            {busy === "__create__" ? "생성 중…" : "새 워크스페이스"}
          </Button>
          {limit !== null ? (
            <p id="workspace-limit" className="font-mono text-xs text-muted-foreground">
              {used} / {limit}개 사용 중{atLimit ? " — 새로 만들려면 쓰지 않는 워크스페이스를 정지한 뒤 삭제하세요(삭제가 끝나야 자리가 납니다)." : ""}
            </p>
          ) : null}
          <FormError id="workspace-create-error" className="w-full">{createError}</FormError>
        </form>
      </div>

      {items.length === 0 ? (
        <div className="flex flex-col gap-1 p-6 text-center sm:p-8">
          <p className="text-sm font-medium">아직 워크스페이스가 없습니다</p>
          <p className="text-sm text-muted-foreground">위에서 환경과 템플릿을 고르고 이름을 적은 뒤 <span className="font-mono text-xs">새 워크스페이스</span> 를 누르세요.</p>
        </div>
      ) : (
        <>
          {/* 좁은 화면: 표 대신 카드. 열 다섯 개짜리 표는 375px 에서 가로로 밀어야 정지·삭제가 보였다. */}
          <ul className="divide-y divide-border sm:hidden">
            {items.map((w) => (
              <li key={w.id} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium [overflow-wrap:anywhere]">{w.name}</p>
                    <p className="font-mono text-xs text-muted-foreground">{w.templateName}</p>
                    {note(w)}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1 [&>*]:ml-0" aria-live="polite">{badges(w)}</div>
                </div>
                <div className="mt-3 flex gap-2 [&>*]:flex-1">
                  <Button asChild variant="outline">
                    <a href={`/api/workspaces/${w.id}/open`} target="_blank" rel="noreferrer" aria-label={`${w.name} 열기 (새 탭)`}>
                      열기
                      <ExternalLink aria-hidden />
                    </a>
                  </Button>
                  {controls(w, "default")}
                </div>
                {confirming === w.id && isDeletable(w) ? <div className="mt-3">{confirmDelete(w)}</div> : null}
              </li>
            ))}
          </ul>
          <div className="hidden sm:block">
            <Table>
              <TableHeader>
                <TableRow>
                  {["이름", "템플릿", "상태", "접속"].map((h) => (
                    <TableHead key={h}>{h}</TableHead>
                  ))}
                  <TableHead className="text-right"><span className="sr-only">조작</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.flatMap((w) => [
                  <TableRow key={w.id}>
                    <TableCell className="min-w-[10rem] text-sm">
                      <span className="font-medium text-foreground">{w.name}</span>
                      {note(w)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{w.templateName}</TableCell>
                    {/* 폴링으로 상태가 바뀌면 화면 읽기 프로그램이 조용히 알린다(다른 낭독을 끊지 않게 polite). */}
                    <TableCell className="whitespace-nowrap" aria-live="polite">{badges(w)}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm">
                      <a className="link-nav inline-flex items-center gap-1 py-1" href={`/api/workspaces/${w.id}/open`} target="_blank" rel="noreferrer" aria-label={`${w.name} 열기 (새 탭)`}>
                        열기
                        <ExternalLink aria-hidden className="size-3.5" />
                      </a>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">{controls(w, "sm")}</div>
                    </TableCell>
                  </TableRow>,
                  confirming === w.id && isDeletable(w) ? (
                    <TableRow key={`${w.id}-confirm`}>
                      <TableCell colSpan={5}>{confirmDelete(w)}</TableCell>
                    </TableRow>
                  ) : null,
                ])}
              </TableBody>
            </Table>
          </div>
        </>
      )}
      <FormError className="p-4">{rowError}</FormError>
    </div>
  );
}
