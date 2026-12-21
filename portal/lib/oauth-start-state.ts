// GitHub 로그인·연동을 시작하는 서버 액션이 돌려주는 상태. 성공하면 authorize URL 을 담아
// 돌려주고, 화면(components/oauth-start-button.tsx)이 window.location 으로 이동한다.
export type OAuthStartState = { url?: string };
