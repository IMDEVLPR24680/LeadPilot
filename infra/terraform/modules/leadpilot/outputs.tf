output "url" {
  description = "Where the console is served"
  value       = local.public_url
}

output "cloudfront_domain" {
  value = aws_cloudfront_distribution.main.domain_name
}

output "cluster" {
  value = aws_ecs_cluster.main.name
}

output "services" {
  value = keys(local.services)
}

output "migrate_task_family" {
  value = aws_ecs_task_definition.migrate.family
}

output "private_subnets" {
  description = "For one-off tasks (the migration, the restore drill)"
  value       = aws_subnet.private[*].id
}

output "task_security_group" {
  value = aws_security_group.tasks.id
}

output "app_secret_arn" {
  description = "infra/scripts/init-secrets.sh fills this"
  value       = aws_secretsmanager_secret.app.arn
}

output "db_instance" {
  value = aws_db_instance.main.identifier
}

output "prometheus_workspace" {
  value = aws_prometheus_workspace.main.prometheus_endpoint
}

output "alerts_topic" {
  value = aws_sns_topic.alerts.arn
}

output "ses_events_topic" {
  description = "SNS topic that carries SES delivery events to the API"
  value       = aws_sns_topic.ses_events.arn
}
