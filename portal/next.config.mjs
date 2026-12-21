import { readFileSync } from 'node:fs';

// 화면에 보이는 버전 표기의 유일한 원천은 package.json 의 version 이다. 빌드할 때 문자열로만 박아 넣는다 —
// 클라이언트 컴포넌트(로그인 화면)에서 package.json 을 import 하면 의존성 목록까지 번들에 실린다.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  env: { ICRAP_VERSION: version },
  eslint: { dirs: ['app', 'components', 'lib', 'tests'] },
  experimental: { instrumentationHook: true },
};
export default nextConfig;
