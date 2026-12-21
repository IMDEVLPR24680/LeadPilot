output "state_bucket" {
  description = "Put this in envs/*/backend.tf (bucket)"
  value       = aws_s3_bucket.state.bucket
}

output "deploy_role_arn" {
  description = "Set as the GitHub repository variable AWS_DEPLOY_ROLE_ARN"
  value       = aws_iam_role.deploy.arn
}

output "ecr_registry" {
  description = "Set as the GitHub repository variable ECR_REGISTRY"
  value       = "${local.account_id}.dkr.ecr.${var.region}.amazonaws.com"
}
