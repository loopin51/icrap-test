locals {
  job_namespaces = concat(var.team_namespaces, [var.admin_namespace])
}

resource "kubernetes_service_account" "portal_jobs" {
  metadata {
    name      = "portal-jobs"
    namespace = "kube-system"
  }
}

resource "kubernetes_role" "portal_jobs" {
  for_each = toset(local.job_namespaces)

  metadata {
    name      = "portal-jobs"
    namespace = each.key
  }

  rule {
    api_groups = ["batch"]
    resources  = ["jobs"]
    verbs      = ["create", "delete", "get", "list"]
  }

  rule {
    api_groups = [""]
    resources  = ["pods/log"]
    verbs      = ["get", "list"]
  }

  rule {
    api_groups = [""]
    resources  = ["pods"]
    verbs      = ["get", "list", "delete"]
  }

  rule {
    api_groups = [""]
    resources  = ["persistentvolumeclaims"]
    verbs      = ["get"]
  }

  rule {
    api_groups = ["kueue.x-k8s.io"]
    resources  = ["workloads"]
    verbs      = ["get", "list"]
  }

  rule {
    api_groups = [""]
    resources  = ["events"]
    verbs      = ["get", "list"]
  }

  rule {
    api_groups = ["visibility.kueue.x-k8s.io"]
    resources  = ["localqueues/pendingworkloads"]
    verbs      = ["get"]
  }
}

resource "kubernetes_role_binding" "portal_jobs" {
  for_each = toset(local.job_namespaces)

  metadata {
    name      = "portal-jobs"
    namespace = each.key
  }

  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "Role"
    name      = kubernetes_role.portal_jobs[each.key].metadata[0].name
  }

  subject {
    kind      = "ServiceAccount"
    name      = kubernetes_service_account.portal_jobs.metadata[0].name
    namespace = kubernetes_service_account.portal_jobs.metadata[0].namespace
  }
}

resource "kubernetes_cluster_role" "portal_jobs_namespaces" {
  metadata { name = "portal-jobs-namespaces" }

  rule {
    api_groups = [""]
    resources  = ["namespaces"]
    verbs      = ["get", "list"]
  }
}

resource "kubernetes_cluster_role_binding" "portal_jobs_namespaces" {
  metadata { name = "portal-jobs-namespaces" }

  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "ClusterRole"
    name      = kubernetes_cluster_role.portal_jobs_namespaces.metadata[0].name
  }

  subject {
    kind      = "ServiceAccount"
    name      = kubernetes_service_account.portal_jobs.metadata[0].name
    namespace = kubernetes_service_account.portal_jobs.metadata[0].namespace
  }
}

resource "kubernetes_config_map_v1" "team_membership" {
  metadata {
    name      = "lab-team-membership"
    namespace = "workloads"
  }
  data = {}

  lifecycle {
    ignore_changes = [data]
  }
}

resource "kubernetes_config_map_v1" "workspace_policy" {
  metadata {
    name      = "lab-workspace-policy"
    namespace = "workloads"
  }
  data = {}

  lifecycle {
    ignore_changes = [data]
  }
}

resource "kubernetes_role" "portal_jobs_team_membership" {
  metadata {
    name      = "portal-jobs-team-membership"
    namespace = "workloads"
  }
  rule {
    api_groups = [""]
    resources  = ["configmaps"]
    resource_names = [
      kubernetes_config_map_v1.team_membership.metadata[0].name,
      kubernetes_config_map_v1.workspace_policy.metadata[0].name,
    ]
    verbs = ["get", "patch"]
  }
}

resource "kubernetes_role_binding" "portal_jobs_team_membership" {
  metadata {
    name      = "portal-jobs-team-membership"
    namespace = "workloads"
  }
  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "Role"
    name      = kubernetes_role.portal_jobs_team_membership.metadata[0].name
  }
  subject {
    kind      = "ServiceAccount"
    name      = kubernetes_service_account.portal_jobs.metadata[0].name
    namespace = kubernetes_service_account.portal_jobs.metadata[0].namespace
  }
}
