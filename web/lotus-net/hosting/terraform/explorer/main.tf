terraform {
  required_version = ">= 1.5"
  backend "gcs" {
    bucket = "lotus-network-terraform-state"
    prefix = "lotus-public-home/explorer"
  }
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12.0"
    }
  }
}

locals {
  project = "lotus-network"
  region  = "us-central1"
}

provider "google" {
  project = local.project
  region  = local.region
}

variable "explorer_image" {
  description = "Optional release image for a stateless explorer HTTP service listening on PORT. Supply an immutable image digest."
  type        = string
  default     = null
  validation {
    condition     = var.explorer_image == null || can(regex("@sha256:[0-9a-f]{64}$", var.explorer_image))
    error_message = "Use a container image pinned by SHA-256 digest."
  }
}

variable "enable_gcs" {
  description = "Create a private GCS bucket for explorer data exports."
  type        = bool
  default     = false
}

resource "google_storage_bucket" "exports" {
  count                       = var.enable_gcs ? 1 : 0
  name                        = "lotus-network-explorer-exports"
  location                    = local.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  versioning {
    enabled = true
  }
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_project_service" "run" {
  count              = var.explorer_image == null ? 0 : 1
  project            = local.project
  service            = "run.googleapis.com"
  disable_on_destroy = false
}

resource "google_service_account" "explorer" {
  count        = var.explorer_image == null ? 0 : 1
  account_id   = "lotus-explorer-runtime"
  display_name = "Lotus explorer runtime"
}

resource "google_storage_bucket_iam_member" "reader" {
  count  = var.enable_gcs && var.explorer_image != null ? 1 : 0
  bucket = google_storage_bucket.exports[0].name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.explorer[0].email}"
}

resource "google_cloud_run_v2_service" "explorer" {
  count    = var.explorer_image == null ? 0 : 1
  name     = "lotus-explorer"
  location = local.region
  ingress  = "INGRESS_TRAFFIC_INTERNAL_ONLY"
  template {
    service_account = google_service_account.explorer[0].email
    scaling {
      min_instance_count = 0
      max_instance_count = 2
    }
    containers {
      image = var.explorer_image
    }
  }
  depends_on = [google_project_service.run]
}
