"use client";
import { Button } from "@/components/ui/button";

// Button 은 Radix Slot(createContext)을 쓰는 클라이언트 컴포넌트라 서버 컴포넌트인
// dashboard/page.tsx 에서 직접 렌더할 수 없다 — 이 얇은 클라이언트 경계로 감싼다.
export function LogoutForm() {
  return (
    <form action="/api/logout" method="post">
      <Button type="submit" variant="outline" size="sm">로그아웃</Button>
    </form>
  );
}
