// email: Coder API 의 사용자 객체는 이메일을 항상 준다. 타입에서 선택으로 두는 이유는 값이 없는 응답을
// 신뢰하지 않고 닫는 쪽으로 처리하게 하려는 것이다(lib/identity.ts 의 409 복구).
export interface CoderUser { id: string; username: string; organization_ids: string[]; email?: string; }
export interface CoderTemplate { id: string; name: string; display_name: string; active_version_id: string; }
// resources·agents: 에이전트 연결 상태를 읽는다(빌드는 "running" 인데 파드가 못 떠 있는 상태를 가려내려고).
export interface CoderAgent { status: string; lifecycle_state?: string }
export interface CoderBuild { status: string; transition: string; created_at?: string; resources?: Array<{ agents?: CoderAgent[] }> }
export interface CoderWorkspace {
  id: string; name: string; owner_id: string; owner_name: string; template_name: string;
  latest_build: CoderBuild;
  // 관리자 화면의 유휴 판정에 쓴다. 접속(에이전트 연결·앱 사용) 기준 시각이다.
  last_used_at: string;
  // 생성 시각. 관리자 현황 화면이 "만든 지 며칠" 을 보여 준다.
  created_at?: string;
  // 템플릿의 현재 활성 버전. 시작 빌드를 이 버전에 고정할 때 쓴다(lib/workspaces.ts startWorkspace).
  template_active_version_id?: string;
  // 마지막 빌드가 활성 버전보다 낡았는가(Coder 가 계산해 준다).
  outdated?: boolean;
}
export type Transition = "start" | "stop" | "delete";
