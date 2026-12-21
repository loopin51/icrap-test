resource "kubernetes_namespace" "coder" {
  metadata {
    name = var.namespace
    labels = {
      "lab.namespace/purpose" = "coder-controlplane"
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "kubernetes_limit_range" "coder" {
  metadata {
    name      = "coder-defaults"
    namespace = kubernetes_namespace.coder.metadata[0].name
  }
  spec {
    limit {
      type = "Container"
      default_request = {
        cpu    = var.coder_default_request_cpu
        memory = var.coder_default_request_memory
      }
    }
  }
}

resource "helm_release" "postgresql" {
  name       = "coder-postgresql"
  repository = "oci://registry-1.docker.io/bitnamicharts"
  chart      = "postgresql"
  version    = var.postgres_chart_version
  namespace  = kubernetes_namespace.coder.metadata[0].name

  values = [yamlencode({
    auth = {
      username = "coder"
      database = "coder"
    }
    image = {
      digest     = var.postgres_image_digest
      pullPolicy = "IfNotPresent"
    }
    primary = {
      nodeSelector = var.control_plane_node_selector
      persistence = {
        enabled      = true
        size         = "8Gi"
        storageClass = var.postgres_storage_class
      }
      resources = {
        requests = { cpu = "250m", memory = "256Mi" }
        limits   = { cpu = "1000m", memory = "1Gi" }
      }
    }
  })]

  lifecycle {
    prevent_destroy = true
  }
}

output "postgres_secret_name" { value = "coder-postgresql" }
output "postgres_host" { value = "coder-postgresql.${var.namespace}.svc.cluster.local" }
output "postgres_database" { value = "coder" }
output "postgres_user" { value = "coder" }
output "namespace" { value = var.namespace }
