terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
      # us_east_1: CloudFront's certificate and WAF must live there. backup: the second region.
      configuration_aliases = [aws.us_east_1, aws.backup]
    }
  }
}
