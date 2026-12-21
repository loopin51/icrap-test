// 모든 화면 머리글의 "ICRAP" 표기와 버전. 버전은 next.config.mjs 가 package.json 에서 빌드 때 넣는다.
export const APP_VERSION = process.env.ICRAP_VERSION ?? "dev";

export function BrandLabel({ section }: { section?: string }) {
  return (
    <p className="mb-1 font-mono text-xs uppercase tracking-[1.4px] text-muted-foreground">
      ICRAP{section ? ` / ${section}` : ""}
      <span className="ml-2 rounded-full border border-border px-1.5 normal-case tracking-normal">v{APP_VERSION}</span>
    </p>
  );
}
