# ICRAP 네트워크 구성

평가 범위에 해당하는 서버와 서비스의 연결을 나타낸다. 호스트명과 IP는 모두 문서용 예시다. 도메인은 `icrap.example` 아래의 예시 이름이며 IP는 문서 예시용으로 예약된 대역에서 골랐다.

## 서버 역할

| 예시 호스트 | 예시 IP | 역할 |
| --- | --- | --- |
| `edge-01` | `198.51.100.10` | HTTPS 리버스 프록시. 도메인과 요청 경로에 따라 포털, 인증 게이트웨이, Coder로 전달한다. |
| `control-01` | `192.0.2.10` | k3s 컨트롤 플레인. Docker에서 포털과 Supabase가 실행되고, k3s에서는 Coder와 Kueue 컨트롤러가 실행된다. |
| `worker-01` | `192.0.2.21` | `a5000-24g` GPU 워커. 워크스페이스와 배치 작업의 Pod가 배치될 수 있다. |
| `worker-02` | `192.0.2.22` | `rtx5080-16g` GPU 워커. 워크스페이스와 배치 작업의 Pod가 배치될 수 있다. |
| `worker-03` | `192.0.2.23` | `a5000-24g` GPU 워커. 워크스페이스와 배치 작업의 Pod가 배치될 수 있다. |

## 접속 경로

```mermaid
flowchart LR
    Browser["사용자 브라우저"] -->|"HTTPS"| Edge["edge-01 · 리버스 프록시"]

    subgraph Control["control-01 · 관리 서버"]
        Portal["Next.js 포털"]
        Auth["Supabase 게이트웨이 · Auth"]
        DB["Supabase PostgreSQL"]
        API["k3s API"]
        Coder["Coder"]
        Kueue["Kueue 컨트롤러"]
    end

    Edge -->|"portal.icrap.example · 4000"| Portal
    Edge -->|"portal.icrap.example/auth/v1/* · 8090"| Auth
    Edge -->|"coder.icrap.example · 30080"| Coder
    Edge -->|"coder.icrap.example/lab-portal/* · 4000"| Portal

    Portal -->|"Docker 내부 · 8000"| Auth
    Portal -->|"Docker 내부 · 5432"| DB
    Portal -->|"Coder API · 30080"| Coder
    Portal -->|"Kubernetes API · 6443"| API
    Coder --> API
    Kueue --> API

    Workers["worker-01~03 · 워크스페이스 및 배치 Pod"] -->|"Tailscale · 6443"| API
    Workers -->|"Coder 에이전트 · 30080"| Coder
```

- **브라우저 → 프록시.** 브라우저는 예시 도메인의 HTTPS 포트 `443`으로 접속한다. 그림의 `4000`, `8090`, `30080`은 프록시가 관리 서버로 전달할 때 사용하는 포트다. 포털의 OAuth 콜백인 `/auth/callback`은 포털로 들어가며, Supabase 인증 API인 `/auth/v1/*`는 게이트웨이로 들어간다.
- **포털 → 내부 서비스.** 포털은 같은 Docker 네트워크에서 게이트웨이 `supabase-kong:8000`과 DB `supabase-db:5432`에 연결한다. 워크스페이스는 Coder API를 통해 관리한다. 배치 작업의 제출과 상태·로그 조회는 Kubernetes API를 통하며, Kueue는 제출된 작업의 자원 할당을 제어한다.
- **관리 서버 ↔ 워커.** 노드 간 통신은 Tailscale 사설망을 사용한다. 워커는 관리 서버의 k3s API에 연결한다. 노드 간 Pod 통신에는 Tailscale 인터페이스 위의 Flannel VXLAN이 사용된다. 워크스페이스 에이전트도 사설망을 통해 Coder에 연결한다.

## 코드에서 확인할 위치

| 확인할 내용 | 파일 |
| --- | --- |
| Coder, Supabase, Kubernetes 연결에 쓰는 환경 변수 | [portal/.env.example](portal/.env.example) |
| 포털의 Kubernetes API 접속과 읽기·작업 제출 설정 | [portal/lib/k8s/client.ts](portal/lib/k8s/client.ts) |
| Coder 서비스의 NodePort | [terraform/modules/coder/coder.tf](terraform/modules/coder/coder.tf) |
| 공개 주소에서 워크스페이스를 여는 경로 | [portal/app/lab-portal/open/route.ts](portal/app/lab-portal/open/route.ts) |
| 팀별 대기열과 GPU 유형 구성 | [terraform/modules/kueue/config.tf](terraform/modules/kueue/config.tf) |

과제의 모의 출력은 [sample-logs/](sample-logs/)에서 확인할 수 있다. 모의 출력은 해당 상황에 필요한 노드만 표시한다.
