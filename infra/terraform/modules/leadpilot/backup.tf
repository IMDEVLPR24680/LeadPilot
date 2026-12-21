# Backups (P6 plan §1.6):
#  - RDS automated backups with point-in-time restore for var.backup_retention_days (data.tf)
#  - AWS Backup: a weekly snapshot, copied to a second region and kept var.backup_copy_retention_days
#  - failed backup or copy jobs email the alerts topic
# The monthly restore drill is infra/scripts/restore-drill.sh (docs/runbook.md).

resource "aws_backup_vault" "main" {
  name        = local.name
  kms_key_arn = aws_kms_key.main.arn
}

resource "aws_kms_key" "backup_copy" {
  provider            = aws.backup
  description         = "${local.name}: cross-region backup copies"
  enable_key_rotation = true
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AccountAdmin"
      Effect    = "Allow"
      Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
      Action    = "kms:*"
      Resource  = "*"
    }]
  })
}

resource "aws_backup_vault" "copy" {
  provider    = aws.backup
  name        = "${local.name}-copy"
  kms_key_arn = aws_kms_key.backup_copy.arn
}

resource "aws_backup_plan" "main" {
  name = local.name
  rule {
    rule_name         = "weekly-cross-region"
    target_vault_name = aws_backup_vault.main.name
    schedule          = "cron(0 2 ? * SUN *)"
    start_window      = 60
    completion_window = 360
    lifecycle { delete_after = var.backup_copy_retention_days }
    copy_action {
      destination_vault_arn = aws_backup_vault.copy.arn
      lifecycle { delete_after = var.backup_copy_retention_days }
    }
  }
}

resource "aws_iam_role" "backup" {
  name = "${local.name}-backup"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "backup.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy_attachment" "backup" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"
}

resource "aws_iam_role_policy_attachment" "restore" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores"
}

resource "aws_backup_selection" "db" {
  name         = "${local.name}-db"
  plan_id      = aws_backup_plan.main.id
  iam_role_arn = aws_iam_role.backup.arn
  resources    = [aws_db_instance.main.arn]
}

resource "aws_backup_vault_notifications" "main" {
  backup_vault_name   = aws_backup_vault.main.name
  sns_topic_arn       = aws_sns_topic.alerts.arn
  backup_vault_events = ["BACKUP_JOB_FAILED", "COPY_JOB_FAILED", "RESTORE_JOB_FAILED"]
}
