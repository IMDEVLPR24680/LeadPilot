# LeadPilot production. Apply from this folder (docs/deployment.md):
#   terraform init -backend-config="bucket=<state bucket from bootstrap>"
#   terraform apply

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
  backend "s3" {
    key          = "leadpilot/production.tfstate"
    region       = "eu-west-1"
    encrypt      = true
    use_lockfile = true
  }
}

locals {
  tags = { project = "leadpilot", environment = "production", managed_by = "terraform" }
}

provider "aws" {
  region = "eu-west-1"
  default_tags { tags = local.tags }
}

# CloudFront's certificate and the WAF web ACL must be in us-east-1.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags { tags = local.tags }
}

# Weekly backup copies go to a second region.
provider "aws" {
  alias  = "backup"
  region = "eu-central-1"
  default_tags { tags = local.tags }
}

module "leadpilot" {
  source    = "../../modules/leadpilot"
  providers = { aws = aws, aws.us_east_1 = aws.us_east_1, aws.backup = aws.backup }

  env             = "production"
  vpc_cidr        = "10.50.0.0/16"
  multi_az        = true
  ecr_registry    = var.ecr_registry
  domain_name     = var.domain_name
  route53_zone_id = var.route53_zone_id
  alert_email     = var.alert_email
  sentry_dsn      = var.sentry_dsn

  monthly_budget_usd = 400
  log_retention_days = 90
  desired_counts     = { web = 2, api = 2, "api-worker" = 1, extractor = 1, "extractor-worker" = 1, agents = 1 }
  # Stays true until the pre-launch checklist is done and the owner says "go live".
  dry_run = var.dry_run
  # Real providers, switched on at go-live (docs/deployment.md §6).
  extra_env = var.extra_env
}

variable "ecr_registry" {
  description = "bootstrap output ecr_registry"
  type        = string
}

variable "alert_email" {
  type = string
}

variable "domain_name" {
  type    = string
  default = ""
}

variable "route53_zone_id" {
  type    = string
  default = ""
}

variable "sentry_dsn" {
  type    = string
  default = ""
}

variable "extra_env" {
  description = "Per-service environment overrides, e.g. { node = { WHATSAPP_PROVIDER = \"meta\" }, agents = { LLM_PROVIDER = \"anthropic\" } }"
  type        = map(map(string))
  default     = {}
}

variable "dry_run" {
  type    = bool
  default = true
}

output "url" { value = module.leadpilot.url }
output "cluster" { value = module.leadpilot.cluster }
output "migrate_task_family" { value = module.leadpilot.migrate_task_family }
output "private_subnets" { value = module.leadpilot.private_subnets }
output "task_security_group" { value = module.leadpilot.task_security_group }
output "app_secret_arn" { value = module.leadpilot.app_secret_arn }
output "db_instance" { value = module.leadpilot.db_instance }
output "alerts_topic" { value = module.leadpilot.alerts_topic }
output "ses_events_topic" { value = module.leadpilot.ses_events_topic }
