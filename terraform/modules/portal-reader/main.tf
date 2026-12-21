resource "kubernetes_service_account" "portal_reader" {
  metadata {
    name      = "portal-reader"
    namespace = "kube-system"
  }
}

resource "kubernetes_cluster_role" "portal_reader" {
  metadata { name = "portal-reader" }

  rule {
    api_groups = [""]
    resources  = ["nodes", "pods", "namespaces"]
    verbs      = ["get", "list"]
  }

  rule {
    api_groups = ["metrics.k8s.io"]
    resources  = ["nodes", "pods"]
    verbs      = ["get", "list"]
  }

  rule {
    api_groups = ["kueue.x-k8s.io"]
    resources  = ["clusterqueues", "localqueues"]
    verbs      = ["get", "list"]
  }

  rule {
    api_groups = ["longhorn.io"]
    resources  = ["volumes"]
    verbs      = ["get", "list"]
  }

}

resource "kubernetes_cluster_role_binding" "portal_reader" {
  metadata { name = "portal-reader" }

  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "ClusterRole"
    name      = kubernetes_cluster_role.portal_reader.metadata[0].name
  }

  subject {
    kind      = "ServiceAccount"
    name      = kubernetes_service_account.portal_reader.metadata[0].name
    namespace = kubernetes_service_account.portal_reader.metadata[0].namespace
  }
}

resource "kubernetes_role" "portal_reader_workload_events" {
  metadata {
    name      = "portal-reader-events"
    namespace = "workloads"
  }
  rule {
    api_groups = [""]
    resources  = ["events"]
    verbs      = ["get", "list"]
  }
}

resource "kubernetes_role_binding" "portal_reader_workload_events" {
  metadata {
    name      = "portal-reader-events"
    namespace = "workloads"
  }
  role_ref {
    api_group = "rbac.authorization.k8s.io"
    kind      = "Role"
    name      = kubernetes_role.portal_reader_workload_events.metadata[0].name
  }
  subject {
    kind      = "ServiceAccount"
    name      = kubernetes_service_account.portal_reader.metadata[0].name
    namespace = kubernetes_service_account.portal_reader.metadata[0].namespace
  }
}
