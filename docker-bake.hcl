# The four product images, multi-arch, as CI publishes them (.github/workflows/images.yml).
# Pushed by digest with an SBOM and provenance; the workflow tags the digest after scanning it.

variable "REGISTRY" {
  default = "local"
}

variable "APP_VERSION" {
  default = ""
}

group "default" {
  targets = ["web", "sync-api", "backup", "postgres"]
}

target "_common" {
  context   = "."
  target    = "prod"
  platforms = ["linux/amd64", "linux/arm64"]
  attest = [
    "type=provenance,mode=max",
    "type=sbom,generator=docker/buildkit-syft-scanner:1.12.0@sha256:ae4f3b554449e7e25548e7d8ccc029d17357348e30c6e3df01b92bc93654d6a9",
  ]
  output = ["type=image,push-by-digest=true,name-canonical=true,push=true"]
}

target "web" {
  inherits   = ["_common"]
  dockerfile = "apps/web/Dockerfile"
  tags       = ["${REGISTRY}/kenelafia/web"]
  args = {
    VITE_SYNC_API_URL   = "/api"
    VITE_OBJECT_STORAGE = "true"
    APP_VERSION         = APP_VERSION
  }
}

target "sync-api" {
  inherits   = ["_common"]
  dockerfile = "apps/sync-api/Dockerfile"
  tags       = ["${REGISTRY}/kenelafia/sync-api"]
  args = {
    APP_VERSION = APP_VERSION
  }
}

target "backup" {
  inherits   = ["_common"]
  dockerfile = "infra/backup/Dockerfile"
  tags       = ["${REGISTRY}/kenelafia/backup"]
}

target "postgres" {
  inherits   = ["_common"]
  dockerfile = "infra/postgres/Dockerfile"
  tags       = ["${REGISTRY}/kenelafia/postgres"]
}
