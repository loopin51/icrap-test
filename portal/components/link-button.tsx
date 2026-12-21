"use client";
import Link from "next/link";
import { Button, type ButtonProps } from "@/components/ui/button";

// 링크를 버튼 모양으로 그린다. Button asChild 는 Radix Slot 이라 클라이언트 컴포넌트에서만 쓴다(서버 컴포넌트면 next build 에서 깨진다).
// `plain` 이면 next/link 대신 <a> 를 쓴다 — 세션을 발급하는 GET 라우트를 프리페치가 미리 부르면 안 된다.
export function LinkButton({ href, plain, children, ...props }: Omit<ButtonProps, "asChild"> & { href: string; plain?: boolean }) {
  return (
    <Button asChild {...props}>
      {plain ? <a href={href}>{children}</a> : <Link href={href}>{children}</Link>}
    </Button>
  );
}
