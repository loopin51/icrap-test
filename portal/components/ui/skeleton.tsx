import { cn } from "@/lib/utils";

// 불러오는 동안 실제 내용과 같은 자리를 잡아 레이아웃이 튀지 않게 한다. 움직임 줄이기 설정이면 깜박이지 않는다(globals.css).
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn("animate-pulse rounded bg-muted", className)} {...props} />;
}
