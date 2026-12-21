variable "env" {
  description = "staging or production"
  type        = string
  validation {
    condition     = contains(["staging", "production"], var.env)
    error_message = "env must be staging or production."
  }
}

variable "region" {
  type    = string
  default = "eu-west-1"
}

variable "vpc_cidr" {
  type    = string
  default = "10.40.0.0/16"
}

variable "image_tag" {
  description = "Image tag deployed by Terraform. Day-to-day deploys come from GitHub Actions, which registers newer task definitions."
  type        = string
  default     = "bootstrap"
}

variable "ecr_registry" {
  description = "<account>.dkr.ecr.<region>.amazonaws.com (bootstrap output)"
  type        = string
}

variable "domain_name" {
  description = "The console's hostname, e.g. app.example.com. Empty: CloudFront's own *.cloudfront.net address (staging only)."
  type        = string
  default     = ""
}

variable "alert_email" {
  description = "Where alerts, budget warnings and backup failures are emailed"
  type        = string
}

variable "monthly_budget_usd" {
  type    = number
  default = 400
}

variable "multi_az" {
  description = "RDS Multi-AZ and a Redis replica"
  type        = bool
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.small"
}

variable "db_allocated_storage_gb" {
  type    = number
  default = 50
}

variable "redis_node_type" {
  type    = string
  default = "cache.t4g.micro"
}

variable "desired_counts" {
  description = "Tasks per service. Staging is scaled to 0 when idle (workflow staging-scale.yml)."
  type        = map(number)
  default     = { web = 1, api = 1, "api-worker" = 1, extractor = 1, "extractor-worker" = 1, agents = 1 }
}

variable "max_counts" {
  description = "Upper bound for CPU-based auto-scaling of web and api"
  type        = number
  default     = 4
}

variable "dry_run" {
  description = "DRY_RUN for every service. Stays true until the pre-launch checklist is done and the owner says go live (docs/phase-6-plan.md §1.7)."
  type        = bool
  default     = true
}

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "backup_retention_days" {
  description = "RDS point-in-time restore window"
  type        = number
  default     = 14
}

variable "backup_copy_retention_days" {
  description = "Weekly cross-region snapshot copies are kept this long"
  type        = number
  default     = 35
}

variable "enable_managed_grafana" {
  description = "Amazon Managed Grafana needs IAM Identity Center turned on in the account first (docs/deployment.md)."
  type        = bool
  default     = false
}

variable "sentry_dsn" {
  description = "Server-side Sentry DSN (empty = off). Not secret by Sentry's design, but kept out of the repo."
  type        = string
  default     = ""
}

variable "extra_env" {
  description = "Extra non-secret environment variables per service, e.g. { api = { EMAIL_PROVIDER = \"ses\" }, extractor = { PLACES_MODE = \"live\" } }. \"node\" applies to api, api-worker and migrate."
  type        = map(map(string))
  default     = {}
}

variable "route53_zone_id" {
  description = "Route 53 hosted zone holding domain_name; needed to validate the certificates and point the name at CloudFront"
  type        = string
  default     = ""
}
