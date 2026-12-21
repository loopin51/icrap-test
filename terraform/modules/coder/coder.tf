data "kubernetes_secret" "postgres" {
  metadata {
    name      = "coder-postgresql"
    namespace = kubernetes_namespace.coder.metadata[0].name
  }
  depends_on = [helm_release.postgresql]
}

resource "kubernetes_secret" "coder_db_url" {
  metadata {
    name      = "coder-db-url"
    namespace = kubernetes_namespace.coder.metadata[0].name
  }
  data = {
    url = "postgres://coder:${data.kubernetes_secret.postgres.data["password"]}@coder-postgresql.${var.namespace}.svc.cluster.local:5432/coder?sslmode=disable"
  }
  type = "Opaque"
}

resource "helm_release" "coder" {
  name       = "coder"
  repository = "https://helm.coder.com/v2"
  chart      = "coder"
  version    = var.coder_chart_version
  namespace  = kubernetes_namespace.coder.metadata[0].name

  values = [yamlencode({
    coder = {
      env = [
        { name = "CODER_PG_CONNECTION_URL", valueFrom = { secretKeyRef = { name = "coder-db-url", key = "url" } } },
        { name = "CODER_ACCESS_URL", value = var.coder_access_url },
        { name = "CODER_DERP_SERVER_ENABLE", value = "true" },
        { name = "CODER_MAX_TOKEN_LIFETIME", value = "168h" },
        { name = "CODER_OAUTH2_GITHUB_DEFAULT_PROVIDER_ENABLE", value = "false" },
      ]
      service = {
        type         = "NodePort"
        httpNodePort = var.coder_node_port
      }

      nodeSelector = var.control_plane_node_selector

      initContainers = [
        {
          name    = "wait-for-postgres"
          image   = "registry-1.docker.io/bitnami/postgresql@${var.postgres_image_digest}"
          command = ["sh", "-c", "until pg_isready -h coder-postgresql -p 5432 -U postgres; do echo 'postgres 대기 중...'; sleep 2; done"]
        }
      ]
    }
  })]

  depends_on = [kubernetes_secret.coder_db_url]
}
