terraform {
  required_providers {
    coder      = { source = "coder/coder", version = "~> 2.0" }
    kubernetes = { source = "hashicorp/kubernetes", version = "~> 2.38" }
  }
}

provider "kubernetes" {
  config_path = null
}

data "coder_workspace" "me" {}
data "coder_workspace_owner" "me" {}

data "coder_parameter" "environment" {
  name         = "environment"
  display_name = "환경"
  description  = "워크스페이스 이미지입니다. 만든 뒤에는 바꿀 수 없습니다."
  type         = "string"
  default      = "ai"
  mutable      = false
  order        = 1
  option {
    name        = "AI 연구"
    value       = "ai"
    description = "Python 3.12·JupyterLab(conda). PyTorch 등은 pip·conda 로 설치합니다."
    icon        = "/emojis/1f9e0.png"
  }
}

locals {
  namespace = "workloads"
  name      = "rtx2-${lower(data.coder_workspace_owner.me.name)}-${lower(data.coder_workspace.me.name)}"
  spec = {
    cpu_request    = "4"
    cpu_limit      = "16"
    memory_request = "16Gi"
    memory_limit   = "48Gi"
    disk           = "100Gi"
    data_disk      = "200Gi"
    gpu            = "2"
    gpu_class      = "rtx5080-16g"
  }
  jupyter_base = "/@${data.coder_workspace_owner.me.name}/${data.coder_workspace.me.name}.main/apps/jupyter"
  shm_size     = "${tonumber(trimsuffix(local.spec.memory_request, "Gi")) * 512}Mi"
}

data "kubernetes_config_map_v1" "team_roster" {
  metadata {
    name      = "lab-team-membership"
    namespace = "workloads"
  }
}

data "kubernetes_resources" "shared_pvcs" {
  api_version    = "v1"
  kind           = "PersistentVolumeClaim"
  namespace      = "workloads"
  label_selector = "lab.shared/team"
}

locals {
  team         = lookup(coalesce(data.kubernetes_config_map_v1.team_roster.data, {}), data.coder_workspace_owner.me.id, "")
  shared_claim = local.team != "" && contains([for p in data.kubernetes_resources.shared_pvcs.objects : p.metadata.name], "shared-${local.team}") ? "shared-${local.team}" : ""
  shared_user  = coalesce(replace(replace(lower(split("@", data.coder_workspace_owner.me.email)[0]), "/[^a-z0-9-]+/", "-"), "/^-+|-+$/", ""), "user")
}

resource "coder_agent" "main" {
  arch = "amd64"
  os   = "linux"
  metadata {
    key          = "shared"
    display_name = "팀 공유"
    interval     = 300
    timeout      = 5
    script       = "if [ -d /shared/users ]; then echo \"${local.team}: /shared/users/${local.shared_user}\"; else echo '팀 공유 볼륨 없음'; fi"
  }

  startup_script = <<-EOT
    set -e
    if [ -d /shared ]; then mkdir -p "/shared/users/${local.shared_user}" 2>/dev/null || true; fi
    code-server --auth none --port 13337 >/tmp/code-server.log 2>&1 &

    (
      set -e
      if [ ! -d "$HOME/miniforge3" ]; then
        if [ -d /opt/lab-seed/miniforge3 ]; then
          cp -a /opt/lab-seed/miniforge3 "$HOME/miniforge3"
        else
          curl -fsSL -o /tmp/miniforge.sh \
            https://github.com/conda-forge/miniforge/releases/latest/download/Miniforge3-Linux-x86_64.sh
          bash /tmp/miniforge.sh -b -p "$HOME/miniforge3"
          rm -f /tmp/miniforge.sh
          "$HOME/miniforge3/bin/conda" install -y -n base python=3.12 jupyterlab
        fi
        "$HOME/miniforge3/bin/conda" init bash
      fi
    ) >/tmp/conda.log 2>&1 || true

    "$HOME/miniforge3/bin/jupyter" lab --no-browser --ip=127.0.0.1 --port=8888 \
      --ServerApp.token='' --ServerApp.allow_remote_access=True \
      --ServerApp.base_url="${local.jupyter_base}" \
      >/tmp/jupyter.log 2>&1 &
  EOT
}

resource "coder_app" "code-server" {
  agent_id     = coder_agent.main.id
  slug         = "code-server"
  display_name = "code-server"
  url          = "http://localhost:13337/?folder=/home/coder"
  icon         = "/icon/code.svg"
  subdomain    = false
  share        = "owner"
}

resource "coder_app" "jupyter" {
  agent_id     = coder_agent.main.id
  slug         = "jupyter"
  display_name = "JupyterLab"
  url          = "http://localhost:8888${local.jupyter_base}"
  icon         = "/icon/jupyter.svg"
  subdomain    = false
  share        = "owner"
}

data "kubernetes_config_map_v1" "workspace_policy" {
  metadata {
    name      = "lab-workspace-policy"
    namespace = "workloads"
  }
}

data "kubernetes_resources" "owner_homes" {
  api_version    = "v1"
  kind           = "PersistentVolumeClaim"
  namespace      = "workloads"
  label_selector = "lab.workspace/home,lab.workspace/owner-id=${data.coder_workspace_owner.me.id}"
}

locals {
  workspace_limit  = 2
  owner_homes      = [for p in data.kubernetes_resources.owner_homes.objects : p.metadata.name]
  is_new_workspace = !contains(local.owner_homes, "${local.name}-home")
  limit_exempt     = lookup(coalesce(data.kubernetes_config_map_v1.workspace_policy.data, {}), data.coder_workspace_owner.me.id, "") == "unlimited"
}

data "kubernetes_resources" "same_name_home" {
  api_version    = "v1"
  kind           = "PersistentVolumeClaim"
  namespace      = "workloads"
  field_selector = "metadata.name=${local.name}-home"
}

data "kubernetes_resources" "same_name_deployment" {
  api_version    = "apps/v1"
  kind           = "Deployment"
  namespace      = "workloads"
  field_selector = "metadata.name=${local.name}"
}

locals {
  name_taken_by_other = anytrue(concat(
    [
      for p in data.kubernetes_resources.same_name_home.objects :
      try(p.metadata.labels["lab.workspace/owner-id"], data.coder_workspace_owner.me.id) != data.coder_workspace_owner.me.id
    ],
    [
      for d in data.kubernetes_resources.same_name_deployment.objects :
      try(d.metadata.labels["coder.owner"], data.coder_workspace_owner.me.name) != data.coder_workspace_owner.me.name
      || try(d.metadata.labels["coder.workspace"], data.coder_workspace.me.name) != data.coder_workspace.me.name
    ],
  ))
}

resource "kubernetes_persistent_volume_claim" "home" {
  metadata {
    name      = "${local.name}-home"
    namespace = local.namespace
    labels = {
      "lab.workspace/home"     = "true"
      "lab.workspace/owner-id" = data.coder_workspace_owner.me.id
    }
  }
  lifecycle {
    precondition {
      condition     = !local.is_new_workspace || local.limit_exempt || length(local.owner_homes) < local.workspace_limit
      error_message = "워크스페이스는 ${local.workspace_limit}개까지 만들 수 있습니다. 정지한 워크스페이스도 개수에 포함됩니다."
    }
    precondition {
      condition     = !local.name_taken_by_other
      error_message = "이름이 겹칩니다: 객체 이름 `${local.name}` 이 다른 사용자(또는 다른 워크스페이스)의 것으로 이미 쓰이고 있습니다. 사용자 이름과 워크스페이스 이름을 하이픈으로 이어 붙이다 보니 경계가 다른 두 조합이 같은 이름이 되는 경우입니다(예: `a-b`/`c` 와 `a`/`b-c`). 다른 워크스페이스 이름으로 다시 만들고, 이 실패한 워크스페이스는 삭제해 주세요. 기존 워크스페이스는 영향이 없습니다."
    }
  }
  wait_until_bound = false
  spec {
    access_modes       = ["ReadWriteOnce"]
    storage_class_name = "longhorn-local"
    resources { requests = { storage = local.spec.disk } }
  }
}

resource "kubernetes_persistent_volume_claim" "data" {
  metadata {
    name      = "${local.name}-data"
    namespace = local.namespace
  }
  wait_until_bound = false
  spec {
    access_modes       = ["ReadWriteOnce"]
    storage_class_name = "longhorn-local"
    resources { requests = { storage = local.spec.data_disk } }
  }
}

resource "kubernetes_secret" "agent_token" {
  count = data.coder_workspace.me.start_count
  metadata {
    name      = "${local.name}-agent"
    namespace = local.namespace
    labels = {
      "coder.workspace" = data.coder_workspace.me.name
      "coder.owner"     = data.coder_workspace_owner.me.name
    }
  }
  data = {
    token = coder_agent.main.token
  }
}

resource "kubernetes_deployment" "main" {
  count = data.coder_workspace.me.start_count
  metadata {
    name      = local.name
    namespace = local.namespace
    labels = {
      "coder.workspace" = data.coder_workspace.me.name
      "coder.owner"     = data.coder_workspace_owner.me.name
    }
  }
  wait_for_rollout = false
  spec {
    replicas = 1
    selector {
      match_labels = {
        "coder.workspace" = data.coder_workspace.me.name
        "coder.owner"     = data.coder_workspace_owner.me.name
      }
    }
    strategy {
      type = "Recreate"
    }
    template {
      metadata {
        labels = {
          "coder.workspace"           = data.coder_workspace.me.name
          "coder.owner"               = data.coder_workspace_owner.me.name
          "lab.workspace/environment" = data.coder_parameter.environment.value
        }
        annotations = {
          "lab.workspace/agent-token-sha256" = sha256(coder_agent.main.token)
        }
      }
      spec {
        node_selector = { "lab.gpu/class" = local.spec.gpu_class }
        security_context {
          run_as_user            = 1000
          fs_group               = 1000
          fs_group_change_policy = "OnRootMismatch"
        }
        container {
          name    = "dev"
          image   = var.workspace_image
          command = ["sh", "-c", coder_agent.main.init_script]
          env {
            name = "CODER_AGENT_TOKEN"
            value_from {
              secret_key_ref {
                name = kubernetes_secret.agent_token[0].metadata[0].name
                key  = "token"
              }
            }
          }
          resources {
            requests = { cpu = local.spec.cpu_request, memory = local.spec.memory_request, "nvidia.com/gpu" = local.spec.gpu, "ephemeral-storage" = "1Gi" }
            limits   = { cpu = local.spec.cpu_limit, memory = local.spec.memory_limit, "nvidia.com/gpu" = local.spec.gpu, "ephemeral-storage" = "30Gi" }
          }
          volume_mount {
            mount_path = "/home/coder"
            name       = "home"
          }
          volume_mount {
            mount_path = "/data"
            name       = "data"
          }
          volume_mount {
            mount_path = "/dev/shm"
            name       = "dshm"
          }
          dynamic "volume_mount" {
            for_each = local.shared_claim != "" ? [1] : []
            content {
              mount_path = "/shared"
              name       = "shared"
            }
          }
        }
        volume {
          name = "home"
          persistent_volume_claim {
            claim_name = kubernetes_persistent_volume_claim.home.metadata[0].name
          }
        }
        volume {
          name = "data"
          persistent_volume_claim {
            claim_name = kubernetes_persistent_volume_claim.data.metadata[0].name
          }
        }
        volume {
          name = "dshm"
          empty_dir {
            medium     = "Memory"
            size_limit = local.shm_size
          }
        }
        dynamic "volume" {
          for_each = local.shared_claim != "" ? [1] : []
          content {
            name = "shared"
            persistent_volume_claim {
              claim_name = local.shared_claim
            }
          }
        }

      }
    }
  }
}

resource "coder_metadata" "spec" {
  resource_id = kubernetes_persistent_volume_claim.home.id

  item {
    key   = "lab.spec.cpu_request"
    value = local.spec.cpu_request
  }
  item {
    key   = "lab.spec.cpu_limit"
    value = local.spec.cpu_limit
  }
  item {
    key   = "lab.spec.memory_request"
    value = local.spec.memory_request
  }
  item {
    key   = "lab.spec.memory_limit"
    value = local.spec.memory_limit
  }
  item {
    key   = "lab.spec.disk"
    value = local.spec.disk
  }
  item {
    key   = "lab.spec.data_disk"
    value = local.spec.data_disk
  }
  item {
    key   = "lab.spec.gpu"
    value = local.spec.gpu
  }
  item {
    key   = "lab.spec.gpu_class"
    value = local.spec.gpu_class
  }
}


variable "workspace_image" {
  type    = string
  default = "icrap-test/workspace:local"
}
