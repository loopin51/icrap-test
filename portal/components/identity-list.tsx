"use client";
// Button 이 Radix Slot(createContext)을 쓰는 사실상 클라이언트 컴포넌트라 서버 컴포넌트에서
// 직접 렌더할 수 없다(logout-form.tsx 참고) — identities 는 서버에서 조회해 props 로만 받는다.
import type { UserIdentity } from "@supabase/supabase-js";
import { Github } from "lucide-react";
import { SubmitButton } from "@/components/ui/submit-button";
import { SectionCard } from "@/components/section-card";
import { linkGithub, unlinkGithub } from "@/app/account/actions";

// provider 는 외부(GoTrue)에서 온 문자열 키라 평범한 객체로 인덱싱하면 "constructor" 같은
// 이름이 프로토타입 멤버를 집어 올 수 있다 — Map 을 쓴다(lib/auth-errors.ts 의
// OAUTH_CODE_KEYS/OAUTH_MESSAGES 와 같은 패턴).
const PROVIDER_LABEL = new Map<string, string>([["email", "이메일"]]);

// GitHub identity_data 의 사용자명 키가 버전에 따라 달라질 수 있어 순서대로 시도한다 —
// 라벨은 부가 정보라, 아무것도 못 찾으면 그냥 "GitHub" 만 보여준다.
function labelFor(identity: UserIdentity): string {
  if (identity.provider !== "github") return PROVIDER_LABEL.get(identity.provider) ?? identity.provider;
  const data = identity.identity_data ?? {};
  const handle = data.user_name ?? data.preferred_username ?? data.email;
  return handle ? `GitHub · ${handle}` : "GitHub";
}

export function IdentityList({ identities }: { identities: UserIdentity[] }) {
  const hasGithub = identities.some((i) => i.provider === "github");
  // GoTrue 는 마지막 로그인 수단은 해제를 거부한다(single_identity_not_deletable) —
  // 실패할 조작을 미리 숨긴다.
  const canUnlink = identities.length > 1;

  return (
    <SectionCard title="연동된 로그인 수단">
      <ul className="flex flex-col divide-y divide-border">
        {identities.map((identity) => (
          <li key={identity.identity_id} className="flex min-h-11 items-center justify-between gap-4 py-2 text-sm first:pt-0">
            <span>{labelFor(identity)}</span>
            {identity.provider === "github" && canUnlink ? (
              <form action={unlinkGithub}>
                <input type="hidden" name="identityId" value={identity.identity_id} />
                <SubmitButton variant="outline" size="sm" pendingText="해제 중…">연동 해제</SubmitButton>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
      {!hasGithub ? (
        <form action={linkGithub} className="mt-3">
          <SubmitButton variant="outline" pendingText="GitHub 로 이동 중…">
            <Github aria-hidden />
            GitHub 연동
          </SubmitButton>
        </form>
      ) : null}
      {hasGithub && !canUnlink ? (
        <p className="mt-3 text-xs text-muted-foreground">유일한 로그인 수단이라 해제할 수 없습니다.</p>
      ) : null}
    </SectionCard>
  );
}
