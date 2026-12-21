resource "kubectl_manifest" "flavor_cpu" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "ResourceFlavor"
    metadata   = { name = "cpu-default" }
  })
  depends_on = [helm_release.kueue]
}

resource "kubectl_manifest" "flavor_mig" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "ResourceFlavor"
    metadata   = { name = "mig-24g" }
    spec       = { nodeLabels = { "lab.gpu/class" = "mig-24g" } }
  })
  depends_on = [helm_release.kueue]
}

resource "kubectl_manifest" "flavor_a5000" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "ResourceFlavor"
    metadata   = { name = "a5000-24g" }
    spec       = { nodeLabels = { "lab.gpu/class" = "a5000-24g" } }
  })
  depends_on = [helm_release.kueue]
}

resource "kubectl_manifest" "flavor_rtx5080" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "ResourceFlavor"
    metadata   = { name = "rtx5080-16g" }
    spec       = { nodeLabels = { "lab.gpu/class" = "rtx5080-16g" } }
  })
  depends_on = [helm_release.kueue]
}

resource "kubectl_manifest" "priority_high" {
  yaml_body = yamlencode({
    apiVersion  = "kueue.x-k8s.io/v1beta2"
    kind        = "WorkloadPriorityClass"
    metadata    = { name = "high" }
    value       = var.priority_high_value
    description = "High priority batch workloads"
  })
  depends_on = [helm_release.kueue]
}

resource "kubectl_manifest" "priority_low" {
  yaml_body = yamlencode({
    apiVersion  = "kueue.x-k8s.io/v1beta2"
    kind        = "WorkloadPriorityClass"
    metadata    = { name = "low" }
    value       = var.priority_low_value
    description = "Low priority (preemptible) batch workloads"
  })
  depends_on = [helm_release.kueue]
}

locals {
  zero_quota = {
    cpu = "0", memory = "0", ephemeral = "0", mig = "0", a5000 = "0", rtx5080 = "0"
  }
  team_vars_quota = {
    cpu       = var.team_cpu_nominal
    memory    = var.team_memory_nominal
    ephemeral = var.team_ephemeral_nominal
    mig       = var.team_mig_gpu_nominal
    a5000     = var.team_a5000_gpu_nominal
    rtx5080   = var.team_rtx5080_gpu_nominal
  }
  cq_quota = { team = local.team_vars_quota, admin = local.zero_quota }
  cq_spec = { for k, q in local.cq_quota : k => {
    cohortName        = "lab"
    namespaceSelector = {}
    preemption = {
      reclaimWithinCohort = "Any"
      withinClusterQueue  = "LowerPriority"
    }
    resourceGroups = [
      {
        coveredResources = ["cpu", "memory", "ephemeral-storage"]
        flavors = [{
          name = "cpu-default"
          resources = [
            { name = "cpu", nominalQuota = q.cpu },
            { name = "memory", nominalQuota = q.memory },
            { name = "ephemeral-storage", nominalQuota = q.ephemeral },
          ]
        }]
      },
      {
        coveredResources = ["nvidia.com/gpu"]
        flavors = [
          { name = "mig-24g", resources = [{ name = "nvidia.com/gpu", nominalQuota = q.mig }] },
          { name = "a5000-24g", resources = [{ name = "nvidia.com/gpu", nominalQuota = q.a5000 }] },
          { name = "rtx5080-16g", resources = [{ name = "nvidia.com/gpu", nominalQuota = q.rtx5080 }] },
        ]
      },
    ]
  } }
}

resource "kubectl_manifest" "cq_team_a" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "ClusterQueue"
    metadata   = { name = "team-a-cq" }
    spec       = local.cq_spec.team
  })
  depends_on = [kubectl_manifest.flavor_cpu, kubectl_manifest.flavor_mig, kubectl_manifest.flavor_a5000, kubectl_manifest.flavor_rtx5080]
}

resource "kubectl_manifest" "cq_team_b" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "ClusterQueue"
    metadata   = { name = "team-b-cq" }
    spec       = local.cq_spec.team
  })
  depends_on = [kubectl_manifest.flavor_cpu, kubectl_manifest.flavor_mig, kubectl_manifest.flavor_a5000, kubectl_manifest.flavor_rtx5080]
}

resource "kubectl_manifest" "lq_team_a" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "LocalQueue"
    metadata   = { name = "team-a-lq", namespace = "team-a" }
    spec       = { clusterQueue = "team-a-cq" }
  })
  depends_on = [kubectl_manifest.cq_team_a, kubernetes_namespace.teams]
}

resource "kubectl_manifest" "lq_team_b" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "LocalQueue"
    metadata   = { name = "team-b-lq", namespace = "team-b" }
    spec       = { clusterQueue = "team-b-cq" }
  })
  depends_on = [kubectl_manifest.cq_team_b, kubernetes_namespace.teams]
}

resource "kubectl_manifest" "cq_admin" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "ClusterQueue"
    metadata   = { name = "${var.admin_namespace}-cq" }
    spec       = local.cq_spec.admin
  })
  depends_on = [kubectl_manifest.flavor_cpu, kubectl_manifest.flavor_mig, kubectl_manifest.flavor_a5000, kubectl_manifest.flavor_rtx5080]
}

resource "kubectl_manifest" "lq_admin" {
  yaml_body = yamlencode({
    apiVersion = "kueue.x-k8s.io/v1beta2"
    kind       = "LocalQueue"
    metadata   = { name = "${var.admin_namespace}-lq", namespace = var.admin_namespace }
    spec       = { clusterQueue = "${var.admin_namespace}-cq" }
  })
  depends_on = [kubectl_manifest.cq_admin, kubernetes_namespace.teams]
}
