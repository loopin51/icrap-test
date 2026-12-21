variable "team_namespaces" {
  description = "포털이 잡을 제출할 팀 네임스페이스. terraform/modules/kueue 의 팀 목록과 같아야 한다."
  type        = list(string)
}

variable "admin_namespace" {
  description = "팀 없는 관리자의 잡 네임스페이스. terraform/modules/kueue 의 admin_namespace 와 같아야 한다."
  type        = string
}
