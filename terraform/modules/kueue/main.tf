resource "helm_release" "kueue" {
  name             = "kueue"
  repository       = "oci://registry.k8s.io/kueue/charts"
  chart            = "kueue"
  version          = var.chart_version
  namespace        = "kueue-system"
  create_namespace = true

  values = [yamlencode({
    controllerManager = {
      nodeSelector = { "node-role.kubernetes.io/control-plane" = "true" }
      featureGates = [{ name = "DisableWaitForPodsReady", enabled = true }]
    }
  })]
}

locals {
  job_namespaces = merge(
    { for ns in var.team_namespaces : ns => { purpose = "batch-team", shared_size = var.team_shared_size } },
    { (var.admin_namespace) = { purpose = "batch-admin", shared_size = var.admin_shared_size } },
  )
}

resource "kubernetes_namespace" "teams" {
  for_each = local.job_namespaces
  metadata {
    name = each.key
    labels = {
      "lab.namespace/purpose"              = each.value.purpose
      "pod-security.kubernetes.io/enforce" = "baseline"
    }
  }
}

resource "kubernetes_limit_range" "teams" {
  for_each = kubernetes_namespace.teams
  metadata {
    name      = "team-defaults"
    namespace = each.value.metadata[0].name
  }
  spec {
    limit {
      type = "Container"
      default_request = {
        cpu    = "100m"
        memory = "128Mi"
      }
    }
  }
}

resource "kubernetes_persistent_volume_claim_v1" "team_shared" {
  for_each = { for k, v in local.job_namespaces : k => v if var.team_shared_enabled }

  metadata {
    name      = "shared"
    namespace = each.key
  }
  spec {
    access_modes       = ["ReadWriteMany"]
    storage_class_name = "longhorn-shared"
    resources {
      requests = {
        storage = each.value.shared_size
      }
    }
  }
  wait_until_bound = false

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [kubernetes_namespace.teams]
}

resource "kubernetes_persistent_volume_v1" "team_shared_workspace" {
  for_each = kubernetes_persistent_volume_claim_v1.team_shared

  metadata {
    name = "shared-${each.key}-workloads"
    labels = {
      "lab.shared/team" = each.key
    }
  }
  spec {
    capacity = {
      storage = local.job_namespaces[each.key].shared_size
    }
    access_modes                     = ["ReadWriteMany"]
    persistent_volume_reclaim_policy = "Retain"
    storage_class_name               = "longhorn-static"
    claim_ref {
      namespace = "workloads"
      name      = "shared-${each.key}"
    }
    persistent_volume_source {
      csi {
        driver        = "driver.longhorn.io"
        volume_handle = each.value.spec[0].volume_name
        fs_type       = "ext4"
        volume_attributes = {
          share      = "true"
          dataEngine = "v1"
        }
      }
    }
  }
  lifecycle {
    ignore_changes = [metadata[0].annotations]
  }
}

resource "kubernetes_persistent_volume_claim_v1" "team_shared_workspace" {
  for_each = kubernetes_persistent_volume_v1.team_shared_workspace

  metadata {
    name      = "shared-${each.key}"
    namespace = "workloads"
    labels = {
      "lab.shared/team" = each.key
    }
  }
  spec {
    access_modes       = ["ReadWriteMany"]
    storage_class_name = "longhorn-static"
    volume_name        = each.value.metadata[0].name
    resources {
      requests = {
        storage = local.job_namespaces[each.key].shared_size
      }
    }
  }
  wait_until_bound = true
}
