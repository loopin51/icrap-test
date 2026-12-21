// 진행 중(시작 중·준비 중·실행 중) 배지 안의 작은 점. 천천히 숨 쉬어 "지금 움직이고 있다" 를 전한다 — 색이 아니라 움직임으로.
// 움직임 줄이기 설정이면 멈춘 점으로 남는다(globals.css). 화면 읽기 프로그램에는 배지 글자가 이미 상태를 말하므로 숨긴다.
export function LiveDot() {
  return <span aria-hidden className="breathe mr-1.5 inline-block size-1.5 rounded-full bg-current" />;
}
