"use client";
import type { WorkspaceView } from "@/lib/workspaces";
import { reclaimPhase, formatDeadline } from "@/lib/admin/reclaim-shared";

// 회수 예고 배너. 홈과 /data 는 워크스페이스와 함께 지워지므로, 기한 안에 무엇을 어디로 옮겨야
// 하는지를 한 곳에서 말한다. 색은 쓰지 않는다(DESIGN.md: 상태색은 한 화면에 하나) — 굵은 테두리와
// 문구로 드러낸다.
export function ReclaimBanner({ items, sharedDir }: { items: WorkspaceView[]; sharedDir: string | null }) {
  const noticed = items.filter((w) => w.reclaim);
  if (noticed.length === 0) return null;
  return (
    <div role="alert" className="border-b-2 border-foreground p-4 sm:p-5">
      <h2 className="mb-2 font-mono text-xs uppercase tracking-[1.4px]">관리자 회수 예고</h2>
      <ul className="mb-3 flex flex-col gap-2">
        {noticed.map((w) => {
          const r = w.reclaim!;
          const { phase, daysLeft } = reclaimPhase(r.deadline);
          return (
            <li key={w.id} className="text-sm">
              <span className="font-semibold">{w.name}</span>
              {" — "}
              {phase === "due"
                ? <>기한({formatDeadline(r.deadline)})이 지났습니다. 언제든 삭제될 수 있습니다.</>
                : <>{formatDeadline(r.deadline)} 이후 삭제됩니다(D-{daysLeft}).</>}
              <span className="block text-muted-foreground">사유: {r.reason}</span>
            </li>
          );
        })}
      </ul>
      <p className="text-sm">
        삭제되면 홈과 <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">/data</code> 는 복구할 수 없습니다. 계속 쓸 결과·데이터는 기한 전에{" "}
        {sharedDir
          ? <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">{sharedDir}</code>
          : <>팀 공유 볼륨으로 옮겨야 하는데, 아직 팀에 배정되지 않아 <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">/shared</code> 가 없습니다 — 관리자에게 팀 배정을 요청하고 워크스페이스를 재시작하세요</>}
        {sharedDir ? " 으로 옮기세요." : "."}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">옮긴 뒤에는 기한을 기다리지 않고 직접 정지·삭제해도 됩니다.</p>
    </div>
  );
}
