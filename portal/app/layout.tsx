import type { Metadata, Viewport } from "next";
import { Grain } from "@/components/grain";
import "./globals.css";

export const metadata: Metadata = { title: "ICRAP", description: "Integrated Compute Resource Allocation Platform — 연구팀 GPU 자원 할당 포털" };

// 주소창·상태 표시줄을 종이색/잉크색에 맞춘다(DESIGN.md paper #f1ede4, dark paper #171614).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // 아래 탭 막대가 홈 표시줄 아래까지 종이로 채우고 env(safe-area-inset-bottom) 만큼 띄운다(globals.css .tab-bar).
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f1ede4" },
    { media: "(prefers-color-scheme: dark)", color: "#171614" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body className="min-h-screen">
        {/* 키보드 사용자가 매 화면 메뉴 링크 여덟 개를 건너지 않게 한다. 포커스를 받을 때만 보인다. */}
        <a href="#main" className="sr-only z-[10000] rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4">
          본문으로 건너뛰기
        </a>
        <Grain />
        {children}
      </body>
    </html>
  );
}
