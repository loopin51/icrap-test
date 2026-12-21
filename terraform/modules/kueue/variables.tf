variable "chart_version" {
  description = "Kueue helm chart 버전 — kubernetes-sigs/kueue Chart.yaml로 확인 후 고정"
  type        = string
}

variable "team_namespaces" {
  description = "배치 잡 팀 네임스페이스. modules/portal-jobs 의 team_namespaces 와 반드시 같은 값."
  type        = list(string)
  default     = ["team-a", "team-b"]
}

variable "admin_namespace" {
  description = "팀 없는 관리자의 배치 잡 네임스페이스. modules/portal-jobs 의 admin_namespace 와 반드시 같은 값."
  type        = string
  default     = "admin"
}

variable "admin_shared_size" {
  description = "관리자 공유 PVC 용량. 팀 볼륨 합과 더해 태그 디스크의 스케줄 가능 용량을 넘지 않게 둔다."
  type        = string
  default     = "500Gi"
}

variable "team_cpu_nominal" {
  description = "팀별 ClusterQueue의 cpu nominal 쿼터 (cohort 합 = 2배)"
  type        = string
  default     = "12"
}

variable "team_memory_nominal" {
  description = "팀별 ClusterQueue의 memory nominal 쿼터 (cohort 합 = 2배). 잡은 워커에만 뜬다."
  type        = string
  default     = "48Gi"
}

variable "team_ephemeral_nominal" {
  description = "팀별 ClusterQueue의 ephemeral-storage nominal 쿼터 (cohort 합 = 2배)"
  type        = string
  default     = "400Gi"
}

variable "team_mig_gpu_nominal" {
  description = "팀별 mig-24g flavor nvidia.com/gpu nominal (placeholder, Phase B 조정)"
  type        = string
  default     = "4"
}

variable "team_a5000_gpu_nominal" {
  description = "팀별 a5000-24g flavor nvidia.com/gpu nominal (placeholder, Phase B 조정)"
  type        = string
  default     = "1"
}

variable "team_rtx5080_gpu_nominal" {
  description = "팀별 rtx5080-16g flavor nvidia.com/gpu nominal. 해당 노드가 없으면 0."
  type        = string
  default     = "1"
}

variable "priority_high_value" {
  description = "high WorkloadPriorityClass value"
  type        = number
  default     = 1000
}

variable "priority_low_value" {
  description = "low WorkloadPriorityClass value"
  type        = number
  default     = 100
}

variable "team_shared_enabled" {
  description = "팀 ns 마다 shared PVC(RWX, longhorn-shared)를 만들지 여부"
  type        = bool
  default     = false
}

variable "team_shared_size" {
  description = "팀 공유 PVC 용량. 두 팀 합이 태그 디스크의 스케줄 가능 용량을 넘지 않게 둔다."
  type        = string
  default     = "500Gi"
}
