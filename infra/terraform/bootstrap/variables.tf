variable "region" {
  description = "AWS region for everything (decision 2026-12-20: eu-west-1, Ireland)"
  type        = string
  default     = "eu-west-1"
}

variable "github_repository" {
  description = "owner/name of the GitHub repository allowed to deploy"
  type        = string
  default     = "IMDEVLPR24680/LeadPilot"
}
