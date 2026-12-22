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
