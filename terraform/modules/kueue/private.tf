variable "private_queue" {
  description = "개인 노드 전용 큐. null 이면 만들지 않는다."
  type = object({
    name        = string
    owner_label = string
    cpu         = string
    memory      = string
    ephemeral   = string
    gpu         = number
  })
  default = null
}

locals {
  pq = var.private_queue == null ? {} : { (var.private_queue.name) = var.private_queue }
}

resource "kubernetes_namespace" "private" {
  for_each = local.pq
  metadata {
    name   = each.key
    labels = { "lab.node/private" = each.value.owner_label }
  }
}

resource "kubectl_manifest" "flavor_private" {
  for_each = local.pq
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "ResourceFlavor"
    metadata   = { name = "${each.key}-private", labels = { "lab.node/private" = each.value.owner_label } }
    spec = {
      nodeLabels  = { "lab.node/private" = each.value.owner_label }
      tolerations = [{ key = "nvidia.com/gpu", operator = "Exists", effect = "NoSchedule" }]
    }
  })
  depends_on = [helm_release.kueue]
}

resource "kubectl_manifest" "cq_private" {
  for_each = local.pq
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "ClusterQueue"
    metadata   = { name = "${each.key}-cq", labels = { "lab.node/private" = each.value.owner_label } }
    spec = {
      namespaceSelector = { matchLabels = { "kubernetes.io/metadata.name" = each.key } }
      preemption        = { withinClusterQueue = "LowerPriority" }
      resourceGroups = [{
        coveredResources = ["cpu", "memory", "ephemeral-storage", "nvidia.com/gpu"]
        flavors = [{
          name = "${each.key}-private"
          resources = [
            { name = "cpu", nominalQuota = each.value.cpu },
            { name = "memory", nominalQuota = each.value.memory },
            { name = "ephemeral-storage", nominalQuota = each.value.ephemeral },
            { name = "nvidia.com/gpu", nominalQuota = each.value.gpu },
          ]
        }]
      }]
    }
  })
  depends_on = [kubectl_manifest.flavor_private]
}

resource "kubectl_manifest" "lq_private" {
  for_each = local.pq
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "LocalQueue"
    metadata   = { name = "${each.key}-lq", namespace = each.key }
    spec       = { clusterQueue = "${each.key}-cq" }
  })
  depends_on = [kubectl_manifest.cq_private, kubernetes_namespace.private]
}
