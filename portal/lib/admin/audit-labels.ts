// 감사 기록의 동작 이름을 사람이 읽는 말로 바꾼다. 클라이언트 컴포넌트도 쓰므로 서버 전용
// 모듈(pg 등)을 여기 두지 않는다.
//
// ⚠️ 목록에 없는 동작은 원문을 그대로 보여준다. 새 동작이 생겼을 때 화면이 비거나 "알 수 없음"
// 으로 뭉개지면, 정작 그 새 동작을 쫓아야 할 때 아무것도 못 본다.
const LABELS: Record<string, string> = {
  invite_user: "사용자 초대",
  invite_user_requested: "사용자 초대 시도",
  update_user: "계정 변경",
  delete_user: "계정 삭제",
  reset_password: "비밀번호 재설정",
  reset_password_requested: "비밀번호 재설정 시도",
  self_signup_pending: "자가 가입(승인 대기)",
  signup_details_submitted: "가입 정보 입력(이름·학번)",
  assign_team: "팀 배정",
  coder_status_propagated: "Coder 상태 전파",
  coder_status_reconciled: "Coder 상태 조정",
  stop_workspace: "워크스페이스 정지",
  delete_workspace: "워크스페이스 삭제",
  delete_own_workspace: "워크스페이스 삭제(본인)",
  reclaim_scheduled: "회수 예고",
  reclaim_cancelled: "회수 예고 취소",
  job_submit: "잡 제출",
  job_submit_requested: "잡 제출 시도",
  job_cancel: "잡 취소",
  job_pods_reaped: "끝난 잡 파드 정리",
  coder_status_reconcile_missing: "Coder 상태 조정(계정 없음)",
  workspace_start: "워크스페이스 시작(API)",
  workspace_stop: "워크스페이스 정지(API)",
  // 인증·계정(2026-10-04 전범위 확대)
  login: "로그인",
  login_failed: "로그인 실패",
  logout: "로그아웃",
  change_password: "비밀번호 변경",
  change_display_name: "이름 변경", // 실패 행(change_display_name_failed)의 기본 이름
  change_student_id: "학번 변경",
  github_linked: "GitHub 연동",
  github_unlinked: "GitHub 연동 해제",
  open_workspace: "워크스페이스 열기(Coder 세션 발급)",
  // Coder 자체 감사 로그에서 가져온 행(lib/admin/coder-audit.ts). 이름 규칙: coder_<resource_type>_<action>.
  coder_workspace_create: "Coder: 워크스페이스 생성",
  coder_workspace_write: "Coder: 워크스페이스 설정 변경",
  coder_workspace_delete: "Coder: 워크스페이스 삭제",
  coder_workspace_build_start: "Coder: 워크스페이스 시작",
  coder_workspace_build_stop: "Coder: 워크스페이스 정지",
  coder_workspace_build_delete: "Coder: 워크스페이스 삭제 빌드",
  coder_workspace_agent_connect: "Coder: 에이전트 연결",
  coder_workspace_agent_disconnect: "Coder: 에이전트 연결 끊김",
  coder_workspace_app_open: "Coder: 앱 열기",
  coder_workspace_app_close: "Coder: 앱 닫기",
  coder_user_create: "Coder: 사용자 생성",
  coder_user_write: "Coder: 사용자 변경",
  coder_user_delete: "Coder: 사용자 삭제",
  coder_api_key_login: "Coder: 로그인(브라우저)",
  coder_api_key_logout: "Coder: 로그아웃(브라우저)",
  coder_api_key_create: "Coder: 토큰 발급(브라우저)",
  coder_api_key_delete: "Coder: 토큰 삭제(브라우저)",
  coder_template_create: "Coder: 템플릿 생성",
  coder_template_write: "Coder: 템플릿 변경",
  coder_template_delete: "Coder: 템플릿 삭제",
  coder_template_version_create: "Coder: 템플릿 버전 등록",
  coder_template_version_write: "Coder: 템플릿 버전 변경",
};

export function actionLabel(baseAction: string): string {
  return LABELS[baseAction] ?? baseAction;
}

export const TARGET_TYPE_LABELS: Record<string, string> = {
  user: "사람", workspace: "워크스페이스", job: "잡", template: "템플릿", system: "시스템",
};

// 이미 다른 열에 나오는 키는 상세에서 뺀다 — 같은 값을 두 번 읽게 하지 않는다.
// Coder 에서 가져온 행의 식별용 키(source·coderAuditId 등)도 뺀다 — 출처는 배지로, 실패는 실패 배지로 이미 보인다.
const SHOWN_ELSEWHERE = new Set(["actorEmail", "email", "name", "source", "coderAuditId", "coderUser", "resourceType", "coderAction", "statusCode"]);

export function detailSummary(detail: Record<string, unknown>): string {
  return Object.entries(detail)
    .filter(([k]) => !SHOWN_ELSEWHERE.has(k))
    .map(([k, v]) => `${k}=${typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}
