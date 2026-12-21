# ECS on Fargate. Six services from four images (plus the migration task). Every task runs
# an ADOT collector beside the app when it serves metrics (to Managed Prometheus; traces
# to X-Ray).
# Service Connect gives services the same names as docker-compose: http://api:4000,
# http://extractor:8001 and http://agents:8002.

locals {
  host       = var.domain_name != "" ? var.domain_name : aws_cloudfront_distribution.main.domain_name
  public_url = "https://${local.host}"
  redis_url  = "rediss://${aws_elasticache_replication_group.main.primary_endpoint_address}:6379"

  node_env = merge({
    NODE_ENV        = "production"
    DEPLOY_ENV      = var.env
    DRY_RUN         = tostring(var.dry_run)
    DB_HOST         = aws_db_instance.main.address
    DB_PORT         = tostring(aws_db_instance.main.port)
    DB_NAME         = aws_db_instance.main.db_name
    REDIS_URL       = local.redis_url
    EXTRACTOR_URL   = "http://extractor:8001"
    AGENTS_URL      = "http://agents:8002"
    PUBLIC_BASE_URL = local.public_url
    CORS_ORIGINS    = local.public_url
    COOKIE_SECURE   = "true"
    # CloudFront, then the load balancer.
    TRUST_PROXY = "2"
    # Webhooks answer once the event is stored; api-worker applies it (P6 load test).
    WEBHOOK_APPLY = "queue"
    # SES in AWS from the start (sending is still stopped by DRY_RUN); the task role may send.
    EMAIL_PROVIDER              = "ses"
    SES_CONFIGURATION_SET       = aws_sesv2_configuration_set.main.configuration_set_name
    SES_SNS_TOPIC_ARNS          = aws_sns_topic.ses_events.arn
    AWS_REGION                  = var.region
    METRICS_PORT                = "9464"
    OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318"
    SENTRY_DSN                  = var.sentry_dsn
    LOG_PRETTY                  = "false"
  }, lookup(var.extra_env, "node", {}))

  node_secrets = merge(
    { for k in ["JWT_ACCESS_SECRET", "JWT_CHALLENGE_SECRET", "DATA_ENCRYPTION_KEY", "BLIND_INDEX_KEY", "INTERNAL_SERVICE_TOKEN", "TRACKING_SECRET", "META_VERIFY_TOKEN", "META_ACCESS_TOKEN", "META_APP_SECRET"] : k => "${local.app_secret}:${k}::" },
    { DB_USER = "${local.db_secret}:username::", DB_PASSWORD = "${local.db_secret}:password::" },
  )

  python_env = {
    NODE_ENV                    = "production"
    DEPLOY_ENV                  = var.env
    DRY_RUN                     = tostring(var.dry_run)
    LOG_LEVEL                   = "info"
    SENTRY_DSN                  = var.sentry_dsn
    OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318"
  }

  services = {
    web = {
      image   = "web", port = 3000, cpu = 512, memory = 1024, command = null, metrics_port = 0, metrics_path = ""
      env     = merge({ DEPLOY_ENV = var.env, SENTRY_DSN = var.sentry_dsn }, lookup(var.extra_env, "web", {}))
      secrets = {}
    }
    api = {
      image   = "api", port = 4000, cpu = 512, memory = 1024, command = null, metrics_port = 9464, metrics_path = "/metrics"
      env     = merge(local.node_env, { API_PORT = "4000", RUN_WORKERS = "false" }, lookup(var.extra_env, "api", {}))
      secrets = local.node_secrets
    }
    "api-worker" = {
      image   = "api", port = 0, cpu = 512, memory = 1024, command = ["node", "dist/worker.js"], metrics_port = 9464, metrics_path = "/metrics"
      env     = merge(local.node_env, { RUN_WORKERS = "true", SCHEDULER_ENABLED = "false" }, lookup(var.extra_env, "api-worker", {}))
      secrets = local.node_secrets
    }
    extractor = {
      image = "extractor", port = 8001, cpu = 512, memory = 1024, command = null, metrics_port = 8001, metrics_path = "/metrics/"
      env = merge(local.python_env, {
        REDIS_URL        = "${local.redis_url}?ssl_cert_reqs=required"
        API_INTERNAL_URL = "http://api:4000"
        AGENTS_URL       = "http://agents:8002"
      }, lookup(var.extra_env, "extractor", {}))
      secrets = { for k in ["INTERNAL_SERVICE_TOKEN", "GOOGLE_PLACES_API_KEY"] : k => "${local.app_secret}:${k}::" }
    }
    "extractor-worker" = {
      image   = "extractor", port = 0, cpu = 1024, memory = 2048, metrics_port = 0, metrics_path = ""
      command = ["/app/.venv/bin/celery", "-A", "extractor.worker", "worker", "--loglevel=INFO", "--concurrency=2", "-Q", "extraction"]
      env = merge(local.python_env, {
        REDIS_URL        = "${local.redis_url}?ssl_cert_reqs=required"
        API_INTERNAL_URL = "http://api:4000"
        AGENTS_URL       = "http://agents:8002"
      }, lookup(var.extra_env, "extractor", {}))
      secrets = { for k in ["INTERNAL_SERVICE_TOKEN", "GOOGLE_PLACES_API_KEY"] : k => "${local.app_secret}:${k}::" }
    }
    agents = {
      image   = "agents", port = 8002, cpu = 512, memory = 1024, command = null, metrics_port = 8002, metrics_path = "/metrics/"
      env     = merge(local.python_env, { LLM_PROVIDER = "mock" }, lookup(var.extra_env, "agents", {}))
      secrets = { for k in ["INTERNAL_SERVICE_TOKEN", "ANTHROPIC_API_KEY"] : k => "${local.app_secret}:${k}::" }
    }
  }
}

resource "aws_ecs_cluster" "main" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enhanced"
  }
  service_connect_defaults { namespace = aws_service_discovery_http_namespace.main.arn }
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name       = aws_ecs_cluster.main.name
  capacity_providers = ["FARGATE", "FARGATE_SPOT"]
  default_capacity_provider_strategy {
    capacity_provider = "FARGATE"
    weight            = 1
  }
}

resource "aws_service_discovery_http_namespace" "main" {
  name = "${local.name}.local"
}

resource "aws_cloudwatch_log_group" "service" {
  for_each          = merge(local.services, { migrate = {} })
  name              = "/leadpilot/${var.env}/${each.key}"
  retention_in_days = var.log_retention_days
  kms_key_id        = aws_kms_key.main.arn
}

# ── IAM ─────────────────────────────────────────────────────────────────────

data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Used by ECS itself to pull images, write logs and read the secrets into the container.
resource "aws_iam_role" "execution" {
  name               = "${local.name}-task-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "execution_secrets" {
  role = aws_iam_role.execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "secretsmanager:GetSecretValue", Resource = [local.app_secret, local.db_secret] },
      { Effect = "Allow", Action = "kms:Decrypt", Resource = aws_kms_key.main.arn },
    ]
  })
}

# What the running app may do. Node services send email through SES; every task's
# collector writes metrics and traces.
resource "aws_iam_role" "task" {
  for_each           = toset(["node", "python"])
  name               = "${local.name}-task-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy" "task_telemetry" {
  for_each = aws_iam_role.task
  role     = each.value.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["aps:RemoteWrite"], Resource = aws_prometheus_workspace.main.arn },
      { Effect = "Allow", Action = ["xray:PutTraceSegments", "xray:PutTelemetryRecords", "xray:GetSamplingRules", "xray:GetSamplingTargets"], Resource = "*" },
    ]
  })
}

resource "aws_iam_role_policy" "task_ses" {
  role = aws_iam_role.task["node"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = ["ses:SendEmail", "ses:SendRawEmail", "ses:GetAccount", "ses:GetEmailIdentity"]
      Resource  = "*"
      Condition = { StringEquals = { "aws:RequestedRegion" = var.region } }
    }]
  })
}

# ── Task definitions ───────────────────────────────────────────────────────

locals {
  adot_image = "public.ecr.aws/aws-observability/aws-otel-collector:v0.43.3"

  containers = {
    for name, s in local.services : name => concat(
      [{
        name                   = name
        image                  = "${var.ecr_registry}/leadpilot/${s.image}:${var.image_tag}"
        essential              = true
        command                = s.command
        environment            = [for k, v in s.env : { name = k, value = v }]
        secrets                = [for k, v in s.secrets : { name = k, valueFrom = v }]
        portMappings           = s.port > 0 ? [{ name = name, containerPort = s.port, protocol = "tcp", appProtocol = "http" }] : []
        readonlyRootFilesystem = false
        logConfiguration = {
          logDriver = "awslogs"
          options = {
            "awslogs-group"         = aws_cloudwatch_log_group.service[name].name
            "awslogs-region"        = var.region
            "awslogs-stream-prefix" = name
          }
        }
        stopTimeout = 60
      }],
      # Only services that serve metrics get a collector (web and extractor-worker don't).
      s.metrics_port == 0 ? [] : [{
        name      = "otel"
        image     = local.adot_image
        essential = false
        environment = [{
          name = "AOT_CONFIG_CONTENT"
          value = templatefile("${path.module}/../../../monitoring/adot-collector.yaml", {
            AWS_REGION           = var.region
            SERVICE_NAME         = name
            METRICS_PATH         = s.metrics_path
            METRICS_PORT         = s.metrics_port
            DEPLOY_ENV           = var.env
            AMP_REMOTE_WRITE_URL = "${aws_prometheus_workspace.main.prometheus_endpoint}api/v1/remote_write"
          })
        }]
        logConfiguration = {
          logDriver = "awslogs"
          options = {
            "awslogs-group"         = aws_cloudwatch_log_group.service[name].name
            "awslogs-region"        = var.region
            "awslogs-stream-prefix" = "otel"
          }
        }
      }],
    )
  }
}

resource "aws_ecs_task_definition" "service" {
  for_each                 = local.services
  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.value.cpu + 256
  memory                   = each.value.memory + 512
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task[contains(["extractor", "extractor-worker", "agents"], each.key) ? "python" : "node"].arn
  container_definitions    = jsonencode(local.containers[each.key])
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  # GitHub Actions registers newer revisions with new image tags.
  lifecycle { ignore_changes = [container_definitions] }
}

# The migration: prisma migrate deploy, the audit append-only triggers and the production seed,
# run once per deploy.
resource "aws_ecs_task_definition" "migrate" {
  family                   = "${local.name}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task["node"].arn
  container_definitions = jsonencode([{
    name      = "migrate"
    image     = "${var.ecr_registry}/leadpilot/migrate:${var.image_tag}"
    essential = true
    # SEED: reference data and the first Super Admin (prisma/seed.ts, production mode); idempotent.
    environment = [for k, v in merge(local.node_env, { SEED = "true" }, lookup(var.extra_env, "migrate", {})) : { name = k, value = v }]
    secrets = [for k, v in merge(local.node_secrets, {
      SEED_ADMIN_EMAIL    = "${local.app_secret}:SEED_ADMIN_EMAIL::"
      SEED_ADMIN_PASSWORD = "${local.app_secret}:SEED_ADMIN_PASSWORD::"
    }) : { name = k, valueFrom = v }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.service["migrate"].name
        "awslogs-region"        = var.region
        "awslogs-stream-prefix" = "migrate"
      }
    }
  }])
  lifecycle { ignore_changes = [container_definitions] }
}

# ── Services ────────────────────────────────────────────────────────────────

resource "aws_ecs_service" "service" {
  for_each                          = local.services
  name                              = each.key
  cluster                           = aws_ecs_cluster.main.id
  task_definition                   = aws_ecs_task_definition.service[each.key].arn
  desired_count                     = lookup(var.desired_counts, each.key, 1)
  launch_type                       = "FARGATE"
  enable_execute_command            = false
  propagate_tags                    = "SERVICE"
  health_check_grace_period_seconds = contains(["web", "api"], each.key) ? 60 : null

  network_configuration {
    subnets          = aws_subnet.private[*].id
    security_groups  = [aws_security_group.tasks.id]
    assign_public_ip = false
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_http_namespace.main.arn
    dynamic "service" {
      for_each = each.value.port > 0 ? [each.value.port] : []
      content {
        port_name = each.key
        client_alias {
          dns_name = each.key
          port     = service.value
        }
      }
    }
  }

  dynamic "load_balancer" {
    for_each = contains(["web", "api"], each.key) ? [each.key] : []
    content {
      target_group_arn = aws_lb_target_group.app[load_balancer.value].arn
      container_name   = load_balancer.value
      container_port   = each.value.port
    }
  }

  # Deploys and the staging scale workflow change these outside Terraform.
  lifecycle { ignore_changes = [task_definition, desired_count] }
}

# ── Auto-scaling (web and api on CPU) ──────────────────────────────────────

resource "aws_appautoscaling_target" "app" {
  for_each           = toset(["web", "api"])
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.service[each.key].name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = lookup(var.desired_counts, each.key, 1)
  max_capacity       = var.max_counts
}

resource "aws_appautoscaling_policy" "cpu" {
  for_each           = aws_appautoscaling_target.app
  name               = "${local.name}-${each.key}-cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = each.value.service_namespace
  resource_id        = each.value.resource_id
  scalable_dimension = each.value.scalable_dimension
  target_tracking_scaling_policy_configuration {
    target_value       = 60
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
    predefined_metric_specification { predefined_metric_type = "ECSServiceAverageCPUUtilization" }
  }
}
