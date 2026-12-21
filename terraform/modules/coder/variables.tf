variable "namespace" {
  description = "Coder 컨트롤플레인/Postgres 네임스페이스 — 연구원 워크로드 쿼터(workloads) 밖"
  type        = string
  default     = "coder"
}

variable "postgres_chart_version" {
  description = "Bitnami postgresql chart 버전 — OCI 레지스트리(oci://registry-1.docker.io/bitnamicharts)의 index.yaml로 확인 후 고정. 이미지는 postgres.tf에서 digest로 별도 고정."
  type        = string
}

variable "coder_default_request_cpu" {
  description = "coder ns LimitRange 컨테이너 기본 CPU request (쿼터 없이 무제한 확장만 방지)"
  type        = string
  default     = "100m"
}

variable "coder_default_request_memory" {
  description = "coder ns LimitRange 컨테이너 기본 메모리 request"
  type        = string
  default     = "128Mi"
}

variable "coder_chart_version" {
  description = "Coder helm chart 버전 — https://helm.coder.com/v2/index.yaml로 확인 후 고정"
  type        = string
}

variable "coder_node_port" {
  description = "Coder 서비스 NodePort — 기존 docker Traefik이 이 포트로 리버스프록시"
  type        = number
  default     = 30080
}

variable "coder_access_url" {
  description = "Coder access URL. Phase A는 Tailscale IP:NodePort(브라우저는 tailnet, 워크스페이스 agent는 노드IP로 도달). 단 NodePort 자체는 0.0.0.0 바인딩이라 tailnet 한정이 아님 → 방화벽으로 별도 제한 필요(coder.tf 주석 참고). Phase B/SP4에서 실제 도메인으로 교체."
  type        = string
  default     = "http://coder.example.test:30080"
}

variable "postgres_storage_class" {
  description = "Coder 전용 Postgres PVC의 StorageClass"
  type        = string
  default     = "longhorn"
}

variable "postgres_image_digest" {
  description = "Bitnami postgresql 이미지 digest(태그가 아닌 digest 로 고정 — Broadcom 이 고정 태그를 유료화)"
  type        = string
  default     = "sha256:046418017a65bb5f14cbaf139af23542a1cdc94cc535fb6c84c5731502e21caf"
}

variable "control_plane_node_selector" {
  description = "coder/postgres 파드를 고정할 노드 셀렉터. 관리 평면은 옮겨 다니면 안 된다."
  type        = map(string)
  default     = { "node-role.kubernetes.io/control-plane" = "true" }
}
