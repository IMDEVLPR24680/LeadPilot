# SES delivery events → SNS → https://<host>/api/v1/webhooks/ses. Bounces and complaints drive
# suppression and the campaign auto-pause (brief §4.4), so they are wired in every environment.
# The sending domain itself is verified by the owner in the SES console (docs/deployment.md §6).

resource "aws_sesv2_configuration_set" "main" {
  configuration_set_name = local.name
  delivery_options {
    tls_policy = "REQUIRE"
  }
  reputation_options {
    reputation_metrics_enabled = true
  }
  sending_options {
    sending_enabled = true
  }
}

resource "aws_sns_topic" "ses_events" {
  name              = "${local.name}-ses-events"
  kms_master_key_id = aws_kms_key.main.arn
}

resource "aws_sns_topic_policy" "ses_events" {
  arn = aws_sns_topic.ses_events.arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "SesPublish"
      Effect    = "Allow"
      Principal = { Service = "ses.amazonaws.com" }
      Action    = "sns:Publish"
      Resource  = aws_sns_topic.ses_events.arn
      Condition = {
        StringEquals = { "AWS:SourceAccount" = data.aws_caller_identity.current.account_id }
        ArnLike      = { "AWS:SourceArn" = "arn:aws:ses:${var.region}:${data.aws_caller_identity.current.account_id}:configuration-set/${local.name}" }
      }
    }]
  })
}

resource "aws_sesv2_configuration_set_event_destination" "webhook" {
  configuration_set_name = aws_sesv2_configuration_set.main.configuration_set_name
  event_destination_name = "webhook"
  event_destination {
    enabled              = true
    matching_event_types = ["DELIVERY", "BOUNCE", "COMPLAINT", "REJECT", "RENDERING_FAILURE", "DELIVERY_DELAY"]
    sns_destination {
      topic_arn = aws_sns_topic.ses_events.arn
    }
  }
  depends_on = [aws_sns_topic_policy.ses_events]
}

# The API confirms the subscription itself (it only accepts this topic: SES_SNS_TOPIC_ARNS).
# On the first apply the API isn't deployed yet, so the confirmation is lost: after the first
# deploy, replace this subscription once (docs/deployment.md §3).
resource "aws_sns_topic_subscription" "ses_webhook" {
  topic_arn              = aws_sns_topic.ses_events.arn
  protocol               = "https"
  endpoint               = "${local.public_url}/api/v1/webhooks/ses"
  endpoint_auto_confirms = false
}
