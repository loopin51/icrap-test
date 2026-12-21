resource "kubernetes_role" "coder_workloads" {
  metadata {
    name      = "coder-workspace-perms"
    namespace = "workloads"
  }
  rule {
    api_groups = [""]
    resources  = ["pods", "persistentvolumeclaims"]
    verbs      = ["create", "delete", "deletecollection", "get", "list", "patch", "update", "watch"]
  }
  rule {
    api_groups = ["apps"]
    resources  = ["deployments"]
    verbs      = ["create", "delete", "deletecollection", "get", "list", "patch", "update", "watch"]
  }
  rule {
    api_groups = [""]
    resources  = ["secrets"]
    verbs      = ["create", "delete", "get", "patch", "update"]
  }
  rule {
    api_groups     = [""]
    resources      = ["configmaps"]
    resource_names = ["lab-team-membership", "lab-workspace-policy"]
    verbs          = ["get"]
  }
}

resource "kubernetes_role_binding" "coder_workloads" {
  metadata {
    name      = "coder-workspace-perms"
    namespace = "workloads"
  }
  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "Role"
    name      = kubernetes_role.coder_workloads.metadata[0].name
  }
  subject {
    kind      = "ServiceAccount"
    name      = "coder"
    namespace = "coder"
  }
}

resource "kubernetes_role" "coder_longhorn_read" {
  metadata {
    name      = "coder-workspace-longhorn-read"
    namespace = "longhorn-system"
  }
  rule {
    api_groups = ["storage.k8s.io"]
    resources  = ["csistoragecapacities"]
    verbs      = ["get", "list"]
  }
  rule {
    api_groups = ["longhorn.io"]
    resources  = ["replicas"]
    verbs      = ["get", "list"]
  }
}

resource "kubernetes_role_binding" "coder_longhorn_read" {
  metadata {
    name      = "coder-workspace-longhorn-read"
    namespace = "longhorn-system"
  }
  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "Role"
    name      = kubernetes_role.coder_longhorn_read.metadata[0].name
  }
  subject {
    kind      = "ServiceAccount"
    name      = "coder"
    namespace = "coder"
  }
}

resource "kubernetes_cluster_role" "coder_node_read" {
  metadata {
    name = "coder-workspace-node-read"
  }
  rule {
    api_groups = [""]
    resources  = ["nodes"]
    verbs      = ["get", "list"]
  }
  rule {
    api_groups = ["apiextensions.k8s.io"]
    resources  = ["customresourcedefinitions"]
    verbs      = ["get", "list"]
  }
}

resource "kubernetes_cluster_role_binding" "coder_node_read" {
  metadata {
    name = "coder-workspace-node-read"
  }
  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "ClusterRole"
    name      = kubernetes_cluster_role.coder_node_read.metadata[0].name
  }
  subject {
    kind      = "ServiceAccount"
    name      = "coder"
    namespace = "coder"
  }
}
