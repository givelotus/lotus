terraform {
  required_version = ">= 1.5"
  backend "gcs" {
    bucket = "lotus-network-terraform-state"
    prefix = "lotus-public-home/edge"
  }
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.29.0"
    }
  }
}

variable "account_id" {
  type        = string
  description = "Cloudflare account that owns the lotus.net zone."
}

resource "cloudflare_pages_project" "marketing" {
  account_id        = var.account_id
  name              = "lotus-net-public-home"
  production_branch = "main"
}

output "pages_hostname" {
  value = cloudflare_pages_project.marketing.subdomain
}

variable "enable_r2" {
  type        = bool
  default     = true
  description = "Provision the private Lotus object bucket for exports, snapshots and downloadable files."
}

resource "cloudflare_r2_bucket" "objects" {
  count      = var.enable_r2 ? 1 : 0
  account_id = var.account_id
  name       = "lotus-network-objects"
  lifecycle {
    prevent_destroy = true
  }
}

variable "attach_apex" {
  type        = bool
  default     = false
  description = "Register lotus.net with Pages during the approved cutover. The existing zone stack owns the CNAME."
}

resource "cloudflare_pages_domain" "apex" {
  count        = var.attach_apex ? 1 : 0
  account_id   = var.account_id
  project_name = cloudflare_pages_project.marketing.name
  name         = "lotus.net"
}
