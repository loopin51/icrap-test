import Link from "next/link";
import type { AuditPage, AuditFilter } from "@/lib/admin/audit-list";
import { actionLabel, detailSummary, TARGET_TYPE_LABELS } from "@/lib/admin/audit-labels";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Field, Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatKstDateTime } from "@/lib/kst";

// 서버 컴포넌트다. 필터는 form method="get" 으로, 상세 펼치기는 <details> 로 처리해
// 클라이언트 자바스크립트 없이 동작한다 — 감사 기록은 폴링할 대상이 아니다.

// ⚠️ Button(Radix Slot)은 서버 컴포넌트에서 렌더하면 next build 에서 깨진다 — 제출 단추는 같은 모양의 클래스로 직접 그린다.
const submitClass = "inline-flex h-10 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/85 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [@media(pointer:coarse)]:min-h-11";

// 서버 컴포넌트라 로컬 시각 함수(getHours)는 컨테이너의 UTC 를 낸다 — KST 로 고정한다.
const when = (iso: string) => formatKstDateTime(iso, { seconds: true });

/** 지금 필터를 유지한 채 커서만 바꾼 주소. 필터를 잃으면 "다음" 이 딴 목록으로 데려간다. */
function nextHref(filter: AuditFilter, cursor: string): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(filter)) if (v && k !== "before") q.set(k, String(v));
  q.set("before", cursor);
  return `/admin/audit?${q.toString()}`;
}

export function AuditTable({ page, filter, actions }: { page: AuditPage; filter: AuditFilter; actions: string[] }) {
  const filtered = Object.entries(filter).some(([k, v]) => v !== null && k !== "before");

  return (
    <div>
      <form method="get" role="search" aria-label="감사 기록 거르기" className="mb-6 flex flex-wrap items-end gap-3">
        <Field>
          <Label htmlFor="audit-actor">행위자</Label>
          <Input id="audit-actor" name="actor" defaultValue={filter.actor ?? ""} placeholder="이메일 일부" className="w-48" />
        </Field>
        <Field>
          <Label htmlFor="audit-action">동작</Label>
          <NativeSelect id="audit-action" name="action" defaultValue={filter.action ?? ""} className="w-56 max-w-full">
            <option value="">전체</option>
            {actions.map((a) => <option key={a} value={a}>{actionLabel(a)}</option>)}
          </NativeSelect>
        </Field>
        <Field>
          <Label htmlFor="audit-target">대상 종류</Label>
          <NativeSelect id="audit-target" name="targetType" defaultValue={filter.targetType ?? ""} className="w-32">
            <option value="">전체</option>
            {Object.entries(TARGET_TYPE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </NativeSelect>
        </Field>
        <Field>
          <Label htmlFor="audit-from">시작</Label>
          <Input id="audit-from" type="date" name="from" defaultValue={filter.from ?? ""} className="w-auto" />
        </Field>
        <Field>
          <Label htmlFor="audit-to">끝</Label>
          <Input id="audit-to" type="date" name="to" defaultValue={filter.to ?? ""} className="w-auto" />
        </Field>
        <button type="submit" className={submitClass}>거르기</button>
        {filtered ? <Link href="/admin/audit" className="link-inline mb-2.5 font-mono text-xs">필터 지우기</Link> : null}
      </form>

      {page.rows.length === 0 ? (
        <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">{filtered ? "조건에 맞는 기록이 없습니다." : "기록이 없습니다."}</p>
      ) : (
        <Table stack>
          <TableHeader>
            <TableRow>{["시각", "행위자", "동작", "대상", "상세"].map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow>
          </TableHeader>
          <TableBody>
            {page.rows.map((r) => {
              const extra = detailSummary(r.detail);
              return (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap font-mono text-xs">{when(r.createdAt)}</TableCell>
                  <TableCell data-label="행위자" className="text-sm">
                    {r.actorEmail ?? (typeof r.detail.coderUser === "string"
                      // 포털 사람과 이어지지 않은 Coder 사용자(예: 포털이 관리 동작에 쓰는 Coder admin)는 이름을 그대로 보인다.
                      ? <span className="font-mono text-xs">Coder {r.detail.coderUser}</span>
                      : <span className="text-muted-foreground">알 수 없음</span>)}
                    {/* 계정이 지워져도 기록은 남는다 — 그 사실을 감추면 "관리자가 없던 일" 처럼 보인다. */}
                    {r.actorDeleted ? <Badge variant="outline" className="ml-2">삭제된 계정</Badge> : null}
                  </TableCell>
                  <TableCell data-label="동작" className="text-sm">
                    {actionLabel(r.baseAction)}
                    {r.failed ? <Badge variant="destructive" className="ml-2">실패</Badge> : null}
                    {r.detail.source === "coder" ? <Badge variant="outline" className="ml-2">Coder</Badge> : null}
                  </TableCell>
                  <TableCell data-label="대상" className="text-sm">
                    <span className="font-mono text-xs text-muted-foreground">{TARGET_TYPE_LABELS[r.targetType] ?? r.targetType}</span>
                    {r.targetLabel ? <span className="ml-2">{r.targetLabel}</span> : null}
                    <details className="mt-1">
                      <summary className="cursor-pointer font-mono text-xs text-muted-foreground hover:text-foreground">식별자</summary>
                      <code className="font-mono text-xs">{r.targetId}</code>
                    </details>
                  </TableCell>
                  <TableCell data-label="상세" className="max-w-[28rem]">
                    <p className="truncate font-mono text-xs" title={extra || undefined}>{extra || "—"}</p>
                    <details className="mt-1">
                      <summary className="cursor-pointer font-mono text-xs text-muted-foreground hover:text-foreground">원본</summary>
                      <pre className="mt-1 whitespace-pre-wrap break-all rounded-md border border-border bg-muted/60 p-2 font-mono text-xs">{JSON.stringify(r.detail, null, 2)}</pre>
                    </details>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      <div className="mt-6 flex items-center gap-4">
        {page.nextCursor ? (
          <Link href={nextHref(filter, page.nextCursor)} className="link-inline font-mono text-xs">더 오래된 기록 보기 →</Link>
        ) : (
          <span className="font-mono text-xs text-muted-foreground">더 오래된 기록이 없습니다.</span>
        )}
        {filter.before ? <Link href="/admin/audit" className="link-inline font-mono text-xs">최신으로</Link> : null}
      </div>
    </div>
  );
}
