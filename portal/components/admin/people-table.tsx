"use client";
import { useState } from "react";
import type { AdminUserView } from "@/lib/admin/users";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Notice } from "@/components/ui/form-message";
import { SecretValue } from "@/components/ui/copy-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { statusActionFor } from "@/lib/admin/status-action";
import { InviteForm } from "./invite-form";
import { ConfirmInput } from "./confirm-input";
import { formatKstDate } from "@/lib/kst";

const STATUS_LABEL: Record<string, string> = {
  active: "활성", pending: "승인 대기", suspended: "정지", expired: "만료됨", no_profile: "프로필 없음",
};

export function PeopleTable({ initial, meUserId, teams }: { initial: AdminUserView[]; meUserId: string; teams: string[] }) {
  const [items, setItems] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);
  // 발급된 임시 비밀번호는 여기에만 잠깐 머문다. 새로고침하면 다시 볼 수 없다 —
  // 초대와 같은 규칙이다(서버는 이 값을 로그에도 감사에도 남기지 않는다).
  const [issued, setIssued] = useState<{ email: string; tempPassword: string } | null>(null);

  async function refresh() {
    const r = await fetch("/api/admin/users");
    if (!r.ok) return;
    const data = await r.json().catch(() => ({}));
    setItems(data.users);
    // GET 도 조정(reconcile) 결과로 degraded 를 실어 보낼 수 있다 — Coder 쪽이 최신이
    // 아닐 수 있음을 알린다. 이미 다른 오류가 떠 있으면 그걸 덮지 않는다.
    if (data?.degraded?.includes("coder")) {
      setError((prev) => prev ?? "Coder 상태 동기화에 실패했습니다. 목록의 Coder 연결 정보가 최신이 아닐 수 있습니다.");
    }
  }

  async function patch(userId: string, body: Record<string, unknown>) {
    setBusy(userId); setError(null);
    const r = await fetch(`/api/admin/users/${userId}`, { method: "PATCH", body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      setError(data?.detail ?? "변경하지 못했습니다.");
    } else if (data?.degraded?.includes("coder")) {
      // 라우트는 이 경우도 200 을 준다(프로필 변경 자체는 됐으므로) — 본문을 봐야만
      // Coder 전파 실패를 알 수 있다.
      setError("포털에서는 반영됐지만 Coder 계정 반영에 실패했습니다. 다시 시도하거나 관리자에게 문의하세요.");
    }
    await refresh();
    setBusy(null);
  }

  async function reset(userId: string, email: string) {
    setBusy(userId); setError(null); setIssued(null);
    const r = await fetch(`/api/admin/users/${userId}/reset-password`, { method: "POST" });
    const data = await r.json().catch(() => ({}));
    if (r.ok) setIssued({ email, tempPassword: data.tempPassword });
    else setError(data?.detail ?? "비밀번호를 재설정하지 못했습니다.");
    setResetting(null);
    setBusy(null);
  }

  async function remove(userId: string) {
    setBusy(userId); setError(null);
    const r = await fetch(`/api/admin/users/${userId}`, { method: "DELETE" });
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      setError(
        body.error === "workspaces_remain"
          ? `워크스페이스가 남아 있어 삭제할 수 없습니다: ${(body.workspaces ?? []).join(", ")}. 워크스페이스 화면에서 먼저 정리하십시오.`
          : (body.detail ?? "삭제하지 못했습니다."),
      );
    }
    setConfirming(null);
    await refresh();
    setBusy(null);
  }

  return (
    <div>
      <InviteForm onDone={refresh} />
      <Notice tone="error" className="mb-4">{error}</Notice>

      {/* F18: 정지·만료가 켜져 있는 워크스페이스를 멈추지 않는다는 사실은 화면에 있어야 한다.
          처음(2026-09-10)에는 "Coder 세션이 24시간 남는다" 고 경고했지만, 2026-09-14(e468a75)부터
          정지·만료가 Coder 계정 suspend 로 전파되어 세션과 CLI 토큰은 즉시 401 이 된다
          (lib/admin/coder-sync.ts). 그 뒤로도 참인 것은 "실행 중인 워크스페이스는 그대로 돈다" 뿐이다.
          ⚠️ 이 경고는 특정 사용자가 아니라 "정지" 기능 전체의 성질이므로 행이 아니라 화면에
          속한다. 행마다 반복하면 같은 문장이 사용자 수만큼 복제되고, 그 문단이 조작 열의
          최소 폭을 밀어 올려 나머지 열이 글자 단위로 줄바꿈된다(한국어는 어느 글자에서나
          끊긴다). 여기로 올린 것은 표현이 아니라 레이아웃의 문제였다. */}
      <p className="mb-4 rounded-md border border-border p-3 text-xs text-muted-foreground">
        정지·만료되면 포털 접근과 Coder 세션·CLI 토큰이 즉시 막히지만, 이미 켜져 있는 워크스페이스는
        멈추지 않습니다. 자원을 바로 회수해야 하면 워크스페이스 화면에서 직접 정지하십시오.
      </p>

      {/* w-auto 로 두어 표가 셀들이 요구하는 만큼만 넓어지게 한다. w-full 이면 컨테이너에
          자신을 맞춰 넘치는 대신 찌그러지고(overflow-auto 가 있어도 스크롤이 안 생긴다),
          반대로 min-w 를 고정값으로 박으면 버튼이 하나 늘 때마다 그 숫자를 따라 고쳐야 하고
          넓은 화면에서도 불필요한 가로 스크롤이 남는다. nowrap 을 건 셀들이 최소 폭을
          주장하므로, 들어가면 스크롤이 없고 넘칠 때만 생긴다. */}
      <Table stack className="w-auto min-w-full">
        <TableHeader>
          {/* 헤더는 전부 짧은 라벨이라 어느 것도 줄바꿈될 이유가 없다. 걸지 않으면 좁은
              폭에서 "이름" 이 "이/름" 으로 쪼개진다 — 본문 셀만 막고 헤더를 빠뜨리면
              증상이 헤더에만 남는다(1024px 실측). */}
          <TableRow className="[&>th]:whitespace-nowrap">
            <TableHead>이메일</TableHead><TableHead>이름</TableHead><TableHead>학번</TableHead><TableHead>역할</TableHead><TableHead>팀</TableHead>
            <TableHead>상태</TableHead><TableHead>만료</TableHead><TableHead>Coder</TableHead><TableHead>조작</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((u) => {
            const self = u.userId === meUserId;
            return (
              <TableRow key={u.userId}>
                {/* 이메일·이름은 길어질 수 있으니 줄바꿈을 허용한다. 짧은 라벨 열에만
                    whitespace-nowrap 을 건다 — 한국어는 단어 경계가 아니라 글자 단위로
                    끊기므로, 좁아지면 "연구원" 이 세로로 쪼개진다. */}
                <TableCell className="font-mono text-xs">{u.email}</TableCell>
                <TableCell data-label="이름">{u.displayName ?? "—"}</TableCell>
                <TableCell data-label="학번" className="whitespace-nowrap font-mono text-xs">{u.studentId ?? "—"}</TableCell>
                <TableCell data-label="역할" className="whitespace-nowrap">{u.role === "admin" ? "관리자" : "연구원"}</TableCell>
                <TableCell data-label="팀">
                  <NativeSelect
                    inputSize="sm"
                    aria-label={`${u.email} 팀`}
                    value={u.team ?? ""}
                    disabled={busy === u.userId || teams.length === 0}
                    onChange={(e) => patch(u.userId, { team: e.target.value || null })}
                  >
                    <option value="">팀 없음</option>
                    {teams.map((t) => <option key={t} value={t}>{t}</option>)}
                    {/* 배정된 팀의 네임스페이스가 사라졌으면 그 사실을 숨기지 않는다. */}
                    {u.team && !teams.includes(u.team) ? <option value={u.team}>{u.team} (없는 팀)</option> : null}
                  </NativeSelect>
                </TableCell>
                <TableCell data-label="상태" className="whitespace-nowrap">
                  <Badge variant={u.status === "active" ? "default" : "outline"}>{STATUS_LABEL[u.status] ?? u.status}</Badge>
                </TableCell>
                {/* 만료는 날짜를 읽는 곳과 고치는 곳이 같아야 한다. 입력이 조작 열에 있으면
                    관련된 둘이 떨어지고 그 열만 계속 부푼다. 본인 행은 자기 만료일을 바꿀 수
                    없으므로(서버의 self 가드와 같은 규칙) 날짜만 보여준다. */}
                <TableCell data-label="만료" className="whitespace-nowrap font-mono text-xs">
                  {self ? (
                    u.expiresAt ? formatKstDate(u.expiresAt) : "—"
                  ) : (
                    <Input type="date" aria-label={`${u.email} 만료일`} className="h-8 w-[9.5rem] font-mono text-xs md:text-xs"
                      defaultValue={u.expiresAt ? u.expiresAt.slice(0, 10) : ""}
                      onBlur={(e) => {
                        // F11: 탭으로 필드를 지나가기만 해도 값이 안 바뀌었으면 PATCH 를
                        // 보내지 않는다 — 덧붙이기 전용 감사 로그에 update_user 행이
                        // 의미 없이 쌓이는 것을 막는다.
                        const before = u.expiresAt ? u.expiresAt.slice(0, 10) : "";
                        if (e.target.value === before) return;
                        patch(u.userId, { expiresAt: e.target.value ? new Date(e.target.value).toISOString() : null });
                      }} />
                  )}
                </TableCell>
                <TableCell data-label="Coder" className="whitespace-nowrap text-xs text-muted-foreground">
                  {/* 비어 있는 것은 고장이 아니다 — Coder 사용자는 그 사람의 첫 로그인 때 만들어진다. */}
                  {u.hasCoderIdentity ? "연결됨" : "첫 로그인 대기"}
                </TableCell>
                {/* 조작 열만 패딩을 좁힌다 — 버튼이 넷이라 기본 px-4 로는 표가 컨테이너를
                    20px 넘겨 넓은 화면에서도 가로 스크롤이 남는다(1280px 실측). */}
                <TableCell className="px-3">
                  {self ? (
                    <span className="text-xs text-muted-foreground">본인</span>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {/* 버튼 세 개는 한 줄에 둔다. flex-wrap 이면 열이 좁을 때 버튼이 접히고,
                          그만큼 이 열이 세로로 길어져 표 전체가 들쭉날쭉해진다. 표에 min-w 가
                          있으므로 좁은 화면에서는 접는 대신 가로 스크롤이 생긴다. */}
                      <div className="flex gap-1.5 whitespace-nowrap">
                        <Button variant="outline" size="sm" disabled={busy === u.userId}
                          aria-label={`${u.email} ${u.role === "admin" ? "연구원으로 바꾸기" : "관리자로 바꾸기"}`}
                          onClick={() => patch(u.userId, { role: u.role === "admin" ? "researcher" : "admin" })}>
                          {u.role === "admin" ? "연구원으로" : "관리자로"}
                        </Button>
                        <Button variant="outline" size="sm" disabled={busy === u.userId}
                          aria-label={`${u.email} ${statusActionFor(u.rawStatus).label}`}
                          onClick={() => patch(u.userId, { status: statusActionFor(u.rawStatus).next })}>
                          {statusActionFor(u.rawStatus).label}
                        </Button>
                        <Button variant="outline" size="sm" disabled={busy === u.userId}
                          aria-label={`${u.email} 비밀번호 재설정`} aria-expanded={resetting === u.userId}
                          onClick={() => { setResetting(resetting === u.userId ? null : u.userId); setConfirming(null); }}>
                          재설정
                        </Button>
                        <Button variant="outline" size="sm" disabled={busy === u.userId}
                          aria-label={`${u.email} 삭제`} aria-expanded={confirming === u.userId}
                          onClick={() => { setConfirming(confirming === u.userId ? null : u.userId); setResetting(null); }}>
                          삭제
                        </Button>
                      </div>
                      {/* 재설정은 되돌릴 수 없고 상대의 기존 비밀번호를 즉시 무효화한다.
                          실수로 누르면 그 사람이 못 들어오므로 삭제와 같은 이름 대조를 거친다. */}
                      {resetting === u.userId ? (
                        <ConfirmInput expected={u.email} label="이 계정의 비밀번호를 재설정합니다."
                          hint="기존 비밀번호는 즉시 무효가 됩니다. 새 임시 비밀번호는 여기에 한 번만 표시되니 그 자리에서 전달하십시오."
                          busy={busy === u.userId} onConfirm={() => reset(u.userId, u.email)} />
                      ) : null}
                      {issued && issued.email === u.email ? (
                        <div role="status" className="flex flex-col gap-2">
                          <SecretValue value={issued.tempPassword} note="새 임시 비밀번호 — 지금 한 번만 표시됩니다." />
                          <p className="text-xs text-muted-foreground">
                            본인에게 직접 전달하고, 로그인 후 계정 화면에서 바꾸도록 안내하십시오.
                          </p>
                        </div>
                      ) : null}
                      {confirming === u.userId ? (
                        <ConfirmInput expected={u.email} label="이 계정을 삭제합니다."
                          hint="워크스페이스가 남아 있으면 거부됩니다. Coder 사용자는 지우지 않고 비활성화합니다."
                          busy={busy === u.userId} onConfirm={() => remove(u.userId)} />
                      ) : null}
                    </div>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
