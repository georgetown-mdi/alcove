# The relay's alarms and their topic (infra/relay/aws/provision.md, Alarms;
# thresholds: infra/relay/README.md, The alarms). The billing alarm and its
# topic are the management account's, outside this root. The relay apply role
# writes only alarms and topics named alcove-relay-*.

resource "aws_sns_topic" "alarms" {
  name = "alcove-relay-alarms"
}

resource "aws_sns_topic_subscription" "alarms_email" {
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

locals {
  # One datapoint over one period, GreaterThanThreshold, missing data not
  # breaching: the publisher sends nothing on a quiet run.
  relay_count_alarms = {
    "alcove-relay-network-out" = {
      namespace  = "AWS/EC2"
      metric     = "NetworkOut"
      dimensions = { InstanceId = aws_instance.relay.id }
      period     = 3600
      threshold  = var.network_out_alarm_bytes
    }
    "alcove-relay-tokenless-enrollments" = {
      namespace  = "Alcove/Relay"
      metric     = "tokenless_enrollments"
      dimensions = {}
      period     = 21600
      threshold  = 30 * var.relay_total_quota
    }
    "alcove-relay-rate-limit-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "rate_limit_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
    }
    "alcove-relay-client-cap-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "client_cap_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
    }
    "alcove-relay-tokenless-ceiling-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "tokenless_ceiling_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
    }
    "alcove-relay-busy-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "busy_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
    }
    "alcove-relay-websocket-pairing-cap-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "websocket_pairing_cap_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
    }
    "alcove-relay-websocket-upgrade-cap-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "websocket_upgrade_cap_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "relay_count" {
  for_each = local.relay_count_alarms

  alarm_name          = each.key
  namespace           = each.value.namespace
  metric_name         = each.value.metric
  dimensions          = each.value.dimensions
  statistic           = "Sum"
  period              = each.value.period
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = each.value.threshold
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
}

# Fires when two consecutive UTC days hold no heartbeat: a publisher that
# stopped, told apart from a quiet relay.
resource "aws_cloudwatch_metric_alarm" "publisher_heartbeat" {
  alarm_name          = "alcove-relay-publisher-heartbeat"
  namespace           = "Alcove/Relay"
  metric_name         = "publisher_heartbeat"
  statistic           = "Sum"
  period              = 86400
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
}
