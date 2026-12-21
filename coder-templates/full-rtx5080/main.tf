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

data "coder_parameter" "home_disk_gib" {
  name         = "home_disk_gib"
  display_name = "홈 디스크 (GiB)"
  description  = "기본 250GiB, 최대 400GiB. 늘릴 수만 있고 줄일 수는 없습니다."
  type         = "number"
  default      = 250
  mutable      = true
  validation {
    min       = 250
    max       = 400
    monotonic = "increasing"
  }
}

locals {
  data_disk_gib = 500
  node_class    = "rtx5080-16g"
  namespace     = "workloads"
  name          = "f58-${lower(data.coder_workspace_owner.me.name)}-${lower(data.coder_workspace.me.name)}"
  spec = {
    cpu_request    = "18"
    cpu_limit      = "18"
    memory_request = "52Gi"
    memory_limit   = "52Gi"
    disk           = "${data.coder_parameter.home_disk_gib.value}Gi"
    data_disk      = "${local.data_disk_gib}Gi"
    gpu            = "2"
    gpu_class      = "rtx5080-16g"
  }
  jupyter_base = "/@${data.coder_workspace_owner.me.name}/${data.coder_workspace.me.name}.main/apps/jupyter"
  shm_size     = "${tonumber(trimsuffix(local.spec.memory_request, "Gi")) * 512}Mi"
}

data "kubernetes_resources" "gpu_nodes" {
  api_version    = "v1"
  kind           = "Node"
  label_selector = "lab.gpu/class=${local.node_class}"
}

data "kubernetes_resources" "home_capacity" {
  api_version = "storage.k8s.io/v1"
  kind        = "CSIStorageCapacity"
  namespace   = "longhorn-system"
}

data "kubernetes_resources" "home_replicas" {
  api_version    = "longhorn.io/v1beta2"
  kind           = "Replica"
  namespace      = "longhorn-system"
  label_selector = "longhornvolume=${kubernetes_persistent_volume_claim.home.spec[0].volume_name}"
}

data "kubernetes_resources" "data_replicas" {
  api_version    = "longhorn.io/v1beta2"
  kind           = "Replica"
  namespace      = "longhorn-system"
  label_selector = "longhornvolume=${kubernetes_persistent_volume_claim.data.spec[0].volume_name}"
}

locals {
  qty_units = {
    ""   = 1
    "k"  = 1000
    "M"  = 1000000
    "G"  = 1000000000
    "T"  = 1000000000000
    "Ki" = 1024
    "Mi" = 1048576
    "Gi" = 1073741824
    "Ti" = 1099511627776
  }

  gpu_node_names = [for n in data.kubernetes_resources.gpu_nodes.objects : n.metadata.name]

  home_capacity = {
    for c in data.kubernetes_resources.home_capacity.objects :
    c.nodeTopology.matchLabels["kubernetes.io/hostname"] => (
      tonumber(regex("^([0-9.]+)([A-Za-z]*)$", try(c.maximumVolumeSize, "0"))[0])
      * local.qty_units[regex("^([0-9.]+)([A-Za-z]*)$", try(c.maximumVolumeSize, "0"))[1]]
    )
    if c.storageClassName == "longhorn-local"
  }

  home_replica_nodes = distinct([for r in data.kubernetes_resources.home_replicas.objects : r.spec.nodeID if r.spec.nodeID != ""])
  home_current_bytes = max(0, [for r in data.kubernetes_resources.home_replicas.objects : tonumber(r.spec.volumeSize)]...)
  home_wanted_bytes  = data.coder_parameter.home_disk_gib.value * 1073741824

  home_ok_nodes = [
    for n in local.gpu_node_names : n
    if lookup(local.home_capacity, n, 0) >= (
      contains(local.home_replica_nodes, n)
      ? max(0, local.home_wanted_bytes - local.home_current_bytes)
      : local.home_wanted_bytes
    )
  ]
  home_filter_active = length(local.home_capacity) > 0 && length(local.home_replica_nodes) > 0

  data_capacity = {
    for c in data.kubernetes_resources.home_capacity.objects :
    c.nodeTopology.matchLabels["kubernetes.io/hostname"] => (
      tonumber(regex("^([0-9.]+)([A-Za-z]*)$", try(c.maximumVolumeSize, "0"))[0])
      * local.qty_units[regex("^([0-9.]+)([A-Za-z]*)$", try(c.maximumVolumeSize, "0"))[1]]
    )
    if c.storageClassName == "longhorn-local"
  }

  data_replica_nodes = distinct([for r in data.kubernetes_resources.data_replicas.objects : r.spec.nodeID if r.spec.nodeID != ""])
  data_current_bytes = max(0, [for r in data.kubernetes_resources.data_replicas.objects : tonumber(r.spec.volumeSize)]...)
  data_wanted_bytes  = local.data_disk_gib * 1073741824

  data_ok_nodes = [
    for n in local.gpu_node_names : n
    if lookup(local.data_capacity, n, 0) >= (
      (contains(local.data_replica_nodes, n)
        ? max(0, local.data_wanted_bytes - local.data_current_bytes)
      : local.data_wanted_bytes)
      + (contains(local.home_replica_nodes, n)
        ? max(0, local.home_wanted_bytes - local.home_current_bytes)
      : local.home_wanted_bytes)
    )
  ]
  data_filter_active = length(local.data_capacity) > 0 && length(local.data_replica_nodes) > 0

  filter_active = local.home_filter_active || local.data_filter_active
  ok_nodes = [
    for n in local.gpu_node_names : n
    if(!local.home_filter_active || contains(local.home_ok_nodes, n))
    && (!local.data_filter_active || contains(local.data_ok_nodes, n))
  ]
  replica_nodes = distinct(concat(local.home_replica_nodes, local.data_replica_nodes))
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
    key          = "home_disk"
    display_name = "홈 디스크"
    interval     = 60
    timeout      = 5
    script       = <<-EOT
      df -B1 --output=size,used /home/coder | awk -v req=${data.coder_parameter.home_disk_gib.value} 'NR==2 {
        size = $1 / 1073741824; used = $2 / 1073741824
        if (size < req * 0.9) printf "⚠️ 실제 %.0f GiB — 요청한 %d GiB 가 아직 반영되지 않았습니다 · 사용 %.0f GiB\n", size, req, used
        else printf "%.0f / %.0f GiB 사용\n", used, size
      }'
    EOT
  }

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
  lifecycle {
    precondition {
      condition     = !local.filter_active || length(local.ok_nodes) > 0
      error_message = "홈 ${data.coder_parameter.home_disk_gib.value}GiB 와 /data ${local.data_disk_gib}GiB 가 함께 들어갈 자리가 있는 RTX 5080 서버(worker-gpu-b) 가 없습니다. 관리자에게 문의하세요(홈 여유: ${jsonencode(local.home_capacity)}, /data 여유: ${jsonencode(local.data_capacity)})."
    }
  }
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
        node_selector = { "lab.gpu/class" = local.node_class }
        affinity {
          node_affinity {
            dynamic "required_during_scheduling_ignored_during_execution" {
              for_each = local.filter_active ? [1] : []
              content {
                node_selector_term {
                  match_expressions {
                    key      = "kubernetes.io/hostname"
                    operator = "In"
                    values   = local.ok_nodes
                  }
                }
              }
            }
            dynamic "preferred_during_scheduling_ignored_during_execution" {
              for_each = length(local.replica_nodes) > 0 ? [1] : []
              content {
                weight = 100
                preference {
                  match_expressions {
                    key      = "kubernetes.io/hostname"
                    operator = "In"
                    values   = local.replica_nodes
                  }
                }
              }
            }
          }
        }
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
