"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
// ⚠️ lib/admin/teams.ts 는 타입만 가져온다 — 값을 import 하면 pg·k8s 클라이언트가 번들에 끌려온다.
import type { TeamJobCounts, TeamsOverview, TeamView } from "@/lib/admin/teams";
import type { AdminUserView } from "@/lib/admin/users";
import { BYTE_RESOURCES } from "@/lib/cluster/queues";
import { formatBytes, formatCores } from "@/lib/cluster/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Notice } from "@/components/ui/form-message";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const STATUS_LABEL: Record<string, string> = {
  pending: "승인 대기", suspended: "정지", expired: "만료됨", no_profile: "프로필 없음",
};

// 팀 카드(h2) 안의 소제목이라 h3 다. 모양은 다른 화면의 eyebrow 소제목과 같다.
const subTitle = "mb-2 font-mono text-xs uppercase tracking-[1.4px] text-muted-foreground";

const fmt = (name: string, v: number) => (BYTE_RESOURCES.has(name) ? formatBytes(v) : formatCores(v));

function Member({ u, busy, onRemove }: { u: AdminUserView; busy: boolean; onRemove: () => void }) {
  return (
    <TableRow>
      <TableCell className="text-sm">
        {u.email}
        {u.role === "admin" ? <Badge variant="outline" className="ml-2">관리자</Badge> : null}
        {u.status !== "active" ? <Badge variant="outline" className="ml-2">{STATUS_LABEL[u.status] ?? u.status}</Badge> : null}
      </TableCell>
      <TableCell className="w-[1%] text-right">
        <Button variant="outline" size="sm" disabled={busy} aria-label={`${u.email} 팀에서 제외`} onClick={onRemove}>{busy ? "제외 중…" : "제외"}</Button>
      </TableCell>
    </TableRow>
  );
}

function Quota({ team }: { team: TeamView }) {
  if (team.queue === null) return <p className="text-xs text-muted-foreground">쿼터를 읽지 못했습니다.</p>;
  const rows = team.queue.resources.filter((r) => r.nominal > 0 || r.used > 0 || r.borrowed > 0);
  return (
    <>
    {/* 열이 서넛뿐인 짧은 표라 좁은 화면에서도 쌓지 않고 칸 여백만 줄인다 — 375px 카드 안에서 기본 여백으로는 14~33px 넘쳤다. */}
    <Table className="[&_td]:px-2 [&_th]:px-2 sm:[&_td]:px-4 sm:[&_th]:px-4">
      <TableHeader>
        <TableRow>{["자원", "플레이버", "사용 / 기준", "차용"].map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={`${r.flavor}-${r.name}`}>
            <TableCell className="whitespace-nowrap font-mono text-xs">{r.name}</TableCell>
            <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground">{r.flavor}</TableCell>
                <TableCell className="whitespace-nowrap font-mono text-xs">{fmt(r.name, r.used)} / {fmt(r.name, r.nominal)}</TableCell>
                <TableCell className="whitespace-nowrap font-mono text-xs">{r.borrowed ? fmt(r.name, r.borrowed) : "—"}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
    </>
  );
}

function Jobs({ jobs }: { jobs: TeamJobCounts | null }) {
  if (jobs === null) return <span className="text-xs text-muted-foreground">잡을 읽지 못했습니다.</span>;
  const parts: Array<[string, number]> = [["대기", jobs.waiting], ["실행", jobs.running], ["완료", jobs.succeeded], ["실패", jobs.failed]];
  if (jobs.other) parts.push(["알 수 없음", jobs.other]);
  return <span className="font-mono text-xs">{parts.map(([k, v]) => `${k} ${v}`).join(" · ")}</span>;
}

export function TeamCards({ overview }: { overview: TeamsOverview }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});

  // 쓰기는 사람 화면과 같은 라우트를 쓴다 — 팀 존재 대조·감사(assign_team)·게이트가 한 곳에 있다.
  async function assign(userId: string, team: string | null) {
    setBusy(userId); setError(null);
    const r = await fetch(`/api/admin/users/${userId}`, { method: "PATCH", body: JSON.stringify({ team }) });
    if (!r.ok) setError((await r.json().catch(() => ({})))?.detail ?? "변경하지 못했습니다.");
    setBusy(null);
    router.refresh();
  }

  const quotaDown = overview.degraded.includes("queues");

  return (
    <div className="flex flex-col gap-8">
      {quotaDown ? (
        <Notice>
          클러스터 읽기 토큰으로 쿼터를 읽지 못했습니다. 구성원 관리와 잡 현황은 그대로 쓸 수 있습니다.
        </Notice>
      ) : null}
      <Notice tone="error">{error}</Notice>

      {overview.teams.length === 0 ? <p className="text-muted-foreground">배치 팀 네임스페이스가 없습니다.</p> : null}

      {overview.teams.map((t) => {
        const choice = picked[t.name] ?? "";
        return (
          <section key={t.name} aria-labelledby={`team-${t.name}`} className="rounded-xl border border-border bg-card p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id={`team-${t.name}`} className="font-mono text-lg">{t.name}</h2>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Jobs jobs={t.jobs} />
                {t.queue && t.queue.pendingWorkloads > 0 ? <Badge variant="destructive">대기 워크로드 {t.queue.pendingWorkloads}</Badge> : null}
                <Link href="/admin/jobs" className="link-inline font-mono text-xs">잡 보기</Link>
              </div>
            </div>

            <div className="enter-stagger grid grid-cols-1 gap-6 lg:grid-cols-2 [&>*]:min-w-0">
              <div>
                <h3 className={subTitle}>구성원 {t.members.length}</h3>
                {t.members.length === 0 ? (
                  <p className="mb-3 text-sm text-muted-foreground">구성원이 없습니다.</p>
                ) : (
                  <Table>
                    <TableBody>
                      {t.members.map((u) => (
                        <Member key={u.userId} u={u} busy={busy === u.userId} onRemove={() => assign(u.userId, null)} />
                      ))}
                    </TableBody>
                  </Table>
                )}
                <div className="mt-3 flex gap-2">
                  <NativeSelect
                    aria-label={`${t.name} 에 추가할 사람`}
                    aria-describedby={`team-${t.name}-hint`}
                    className="min-w-0 flex-1"
                    value={choice}
                    disabled={overview.unassigned.length === 0}
                    onChange={(e) => setPicked({ ...picked, [t.name]: e.target.value })}
                  >
                    <option value="">{overview.unassigned.length === 0 ? "팀이 없는 사람이 없습니다" : "팀이 없는 사람 선택"}</option>
                    {overview.unassigned.map((u) => <option key={u.userId} value={u.userId}>{u.email}</option>)}
                  </NativeSelect>
                  <Button
                    variant="outline"
                    disabled={!choice || busy !== null}
                    aria-busy={busy === choice && choice !== ""}
                    onClick={async () => { await assign(choice, t.name); setPicked({ ...picked, [t.name]: "" }); }}
                  >추가</Button>
                </div>
                <p id={`team-${t.name}-hint`} className="mt-1 text-xs text-muted-foreground">다른 팀으로 옮기려면 먼저 제외하거나 사람 화면에서 바꾸십시오.</p>
              </div>

              <div>
                <h3 className={subTitle}>쿼터 {t.queue ? `· ${t.queue.name}` : ""}</h3>
                {quotaDown ? <p className="text-xs text-muted-foreground">쿼터를 읽지 못했습니다.</p> : <Quota team={t} />}
              </div>
            </div>
          </section>
        );
      })}

      {overview.orphans.length > 0 ? (
        <section aria-labelledby="team-orphans" className="rounded-xl border border-border-strong p-4 sm:p-5">
          <h2 id="team-orphans" className="mb-1 font-mono text-lg">없는 팀 소속</h2>
          <p className="mb-3 text-sm text-muted-foreground">
            배정된 팀의 네임스페이스가 없어 잡을 제출할 수 없는 사람입니다. 제외한 뒤 다른 팀에 추가하십시오.
          </p>
          <Table>
            <TableHeader><TableRow><TableHead>사람</TableHead><TableHead>배정된 팀</TableHead><TableHead><span className="sr-only">조작</span></TableHead></TableRow></TableHeader>
            <TableBody>
              {overview.orphans.map((u) => (
                <TableRow key={u.userId}>
                  <TableCell className="text-sm">{u.email}</TableCell>
                  <TableCell className="font-mono text-xs">{u.team}</TableCell>
                  <TableCell className="w-[1%] text-right">
                    <Button variant="outline" size="sm" disabled={busy === u.userId} aria-label={`${u.email} 팀에서 제외`} onClick={() => assign(u.userId, null)}>제외</Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
    </div>
  );
}
