"use client";
import { useEffect } from "react";
import { useFormState } from "react-dom";
import { Github } from "lucide-react";
import { SubmitButton } from "@/components/ui/submit-button";
import type { OAuthStartState } from "@/lib/oauth-start-state";

// 서버 액션이 돌려준 authorize URL 로 브라우저를 직접 옮긴다. 서버 액션의 redirect() 에 맡기면
// 포털과 같은 origin 인 /auth/v1/authorize 를 Next.js 가 앱 내부 페이지로 보고 404 를 띄운다
// (app/login/actions.ts 의 signInWithGitHub 참고).
export function OAuthStartButton({
  action,
  label,
  formClassName,
  buttonClassName,
  hidden,
}: {
  action: (prev: OAuthStartState, formData: FormData) => Promise<OAuthStartState>;
  label: string;
  formClassName?: string;
  buttonClassName?: string;
  /** 서버 액션에 함께 보낼 값(예: 로그인 뒤 돌아갈 곳 `next`). */
  hidden?: Record<string, string>;
}) {
  const [state, formAction] = useFormState(action, {});
  useEffect(() => {
    if (state.url) window.location.assign(state.url);
  }, [state.url]);
  return (
    <form action={formAction} className={formClassName}>
      {hidden ? Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />) : null}
      {/* 서버 액션이 끝난 뒤에도 GitHub 로 넘어가기까지 잠깐 걸린다 — 그동안도 눌린 상태로 둔다. */}
      <SubmitButton variant="outline" className={buttonClassName} pendingText="GitHub 로 이동 중…" disabled={Boolean(state.url)}>
        <Github aria-hidden />
        {state.url ? "GitHub 로 이동 중…" : label}
      </SubmitButton>
    </form>
  );
}
