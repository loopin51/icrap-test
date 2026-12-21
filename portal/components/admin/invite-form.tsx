"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldHint, Label } from "@/components/ui/label";
import { FormError } from "@/components/ui/form-message";
import { SecretValue } from "@/components/ui/copy-button";
import { SectionCard } from "@/components/section-card";

export function InviteForm({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 임시 비밀번호는 여기에만 잠깐 머문다. 새로고침하면 다시 볼 수 없다.
  const [issued, setIssued] = useState<{ email: string; tempPassword: string } | null>(null);

  async function submit() {
    if (!email) return;
    setBusy(true);
    setError(null);
    const res = await fetch("/api/admin/users", {
      method: "POST",
      body: JSON.stringify({
        email,
        displayName: displayName || undefined,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      }),
    });
    if (res.ok) {
      const body = await res.json();
      setIssued({ email, tempPassword: body.tempPassword });
      setEmail(""); setDisplayName(""); setExpiresAt("");
      onDone();
    } else {
      setError((await res.json().catch(() => ({})))?.detail ?? "초대에 실패했습니다.");
    }
    setBusy(false);
  }

  return (
    <SectionCard title="새 계정 초대" className="mb-6">
      {/* form 으로 감싸 Enter 로도 초대한다. 서버 액션이 아니라 fetch 라 기본 제출은 막는다. */}
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field>
            <Label htmlFor="invite-email">이메일</Label>
            <Input id="invite-email" type="email" inputMode="email" autoComplete="off" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="invite-name">표시 이름(선택)</Label>
            <Input id="invite-name" autoComplete="off" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="invite-expires">만료일(선택)</Label>
            <Input id="invite-expires" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} aria-describedby="invite-expires-hint" />
          </Field>
        </div>
        <FieldHint id="invite-expires-hint">
          만료일을 비우면 기간 제한이 없습니다. 만료된 계정은 로그인해도 자원을 쓸 수 없지만, 이미 떠 있는
          워크스페이스는 자동으로 멈추지 않습니다.
        </FieldHint>
        <div>
          <Button type="submit" disabled={busy || !email} aria-busy={busy}>{busy ? "만드는 중…" : "초대"}</Button>
        </div>
        <FormError>{error}</FormError>
      </form>
      {issued ? (
        <div role="status" className="mt-4 flex flex-col gap-2">
          <p className="text-sm">
            <strong>{issued.email}</strong> 계정을 만들었습니다. 아래 임시 비밀번호를 본인에게 직접 전달하십시오.
          </p>
          <SecretValue value={issued.tempPassword} />
          <p className="text-xs text-muted-foreground">
            이 값은 지금 한 번만 표시됩니다. 화면을 벗어나면 다시 볼 수 없으므로 지금 옮겨 적으십시오.
            본인은 로그인 후 <code className="font-mono">/account</code> 에서 비밀번호를 바꿀 수 있습니다.
          </p>
        </div>
      ) : null}
    </SectionCard>
  );
}
