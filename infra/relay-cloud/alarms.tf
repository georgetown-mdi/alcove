# The relay's alarms and their topic (thresholds: infra/relay/README.md, The
# alarms). The billing alarm and its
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

data "aws_region" "current" {}

locals {
  playbook = "https://github.com/georgetown-mdi/alcove/blob/main/infra/relay/PLAYBOOK.md"

  # $0.99 of traffic at $0.09 a GB, us-west-2's price for data out to the
  # internet (AWS's pricing API, 2026-12-20).
  shutoff_bytes = 11000000000

  # One datapoint over one period, GreaterThanThreshold, missing data not
  # breaching: the publisher sends nothing on a quiet run.
  relay_count_alarms = {
    "alcove-relay-network-out" = {
      namespace  = "AWS/EC2"
      metric     = "NetworkOut"
      dimensions = { InstanceId = aws_instance.relay.id }
      period     = 3600
      threshold  = var.network_out_alarm_bytes
      meaning    = "The relay server sent more traffic in an hour than in the busiest hour its threshold was set from."
    }
    "alcove-relay-tokenless-enrollments" = {
      namespace  = "Alcove/Relay"
      metric     = "tokenless_enrollments"
      dimensions = {}
      period     = 21600
      threshold  = 30 * var.relay_total_quota
      meaning    = "More exchanges registered with the relay without a token in six hours than the relay could serve if each one used it."
    }
    "alcove-relay-rate-limit-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "rate_limit_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
      meaning    = "The relay's registrar refused requests from a client that sent them too fast."
    }
    "alcove-relay-client-cap-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "client_cap_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
      meaning    = "The relay's registrar refused a client that already had as many exchanges registered as one client may."
    }
    "alcove-relay-tokenless-ceiling-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "tokenless_ceiling_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
      meaning    = "The relay's registrar refused new exchanges because as many as it allows without a token were already registered."
    }
    "alcove-relay-busy-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "busy_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
      meaning    = "The relay's registrar refused connections because too many were open at once."
    }
    "alcove-relay-websocket-pairing-cap-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "websocket_pairing_cap_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
      meaning    = "The WebSocket relay turned away an exchange because as many as it allows were already open."
    }
    "alcove-relay-websocket-upgrade-cap-refusals" = {
      namespace  = "Alcove/Relay"
      metric     = "websocket_upgrade_cap_refusals"
      dimensions = {}
      period     = 3600
      threshold  = 0
      meaning    = "The WebSocket relay turned away a connection because too many were open that had not yet named an exchange."
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "relay_count" {
  for_each = local.relay_count_alarms

  alarm_name          = each.key
  alarm_description   = "${each.value.meaning} ${local.playbook}"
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

# Fires on one reading of coturn's open allocations at the total quota. The
# publisher reads them every five minutes outside its quiet hours. A period has
# no datapoint where none are open, and also where the count could not be read
# or published; an unread count holds back the day's heartbeat.
resource "aws_cloudwatch_metric_alarm" "relay_full" {
  alarm_name          = "alcove-relay-full"
  alarm_description   = "The TURN relay has as many relayed connections open as it allows, so new exchanges cannot use it until some close. ${local.playbook}"
  namespace           = "Alcove/Relay"
  metric_name         = "open_allocations"
  statistic           = "Maximum"
  period              = 600
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.relay_total_quota
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
}

# Fires when two consecutive UTC days hold no heartbeat: a publisher that
# stopped, told apart from a quiet relay.
resource "aws_cloudwatch_metric_alarm" "publisher_heartbeat" {
  alarm_name          = "alcove-relay-publisher-heartbeat"
  alarm_description   = "The relay server has not reported all its counts and the days left on its certificates for two days, so the alarms on them may not fire. ${local.playbook}"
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

# Fires when the relays pause at the daily traffic budget, and sends a second
# notice when they start again. The publisher sends one datapoint at each
# change, so missing data leaves the alarm as it was.
resource "aws_cloudwatch_metric_alarm" "relays_paused" {
  alarm_name          = "alcove-relay-relays-paused"
  alarm_description   = "The relays paused because the server sent its daily traffic budget, so exchanges that need them fail until they start again. In the OK state, they have started again. ${local.playbook}"
  namespace           = "Alcove/Relay"
  metric_name         = "relays_paused"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "ignore"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}

# The publisher reads each certificate as served, once a day, so one datapoint
# decides and missing data leaves the alarm as it was. A certificate it cannot
# read withholds the heartbeat, whose alarm then fires. The threshold is under
# the 30 days before expiry at which both renewals start, and is derived in
# infra/relay/README.md, The alarms.
resource "aws_cloudwatch_metric_alarm" "certificate_expiry" {
  for_each = {
    "alcove-relay-certificate-expiry" = {
      namespace = "Alcove/Relay"
      metric    = "relay_certificate_days_left"
      meaning   = "The relay's certificate has under 21 days left, so its daily renewal is failing or the relay did not take the new certificate. When it expires, exchanges that need the relay fail."
    }
    "alcove-relay-broker-certificate-expiry" = {
      namespace = "Alcove/Relay"
      metric    = "broker_certificate_days_left"
      meaning   = "The coordination server's certificate has under 21 days left, so its daily renewal is failing or the server did not take the new certificate. When it expires, no new exchange that uses the project's coordination service can start, including every browser-to-browser exchange in the hosted web application."
    }
  }

  alarm_name          = each.key
  alarm_description   = "${each.value.meaning} ${local.playbook}"
  namespace           = each.value.namespace
  metric_name         = each.value.metric
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  comparison_operator = "LessThanThreshold"
  threshold           = 21
  treat_missing_data  = "ignore"
  alarm_actions       = [aws_sns_topic.alarms.arn]
}

# Each stops the server. An alarm acts only as it enters ALARM, so a server
# started while the one-day alarm is still in ALARM is not stopped by it again:
# infra/relay/aws/turn-on.sh raises that alarm's threshold before it starts the
# server, and reads the declared amount from the one-hour alarm. The one-hour
# alarm covers a server started without the script. It can also stop one the
# script started, since it counts what the server sent in the hour before.
resource "aws_cloudwatch_metric_alarm" "shutoff" {
  for_each = {
    "alcove-relay-shutoff-day" = {
      period = 86400
      window = "day"
    }
    "alcove-relay-shutoff-hour" = {
      period = 3600
      window = "hour"
    }
  }

  alarm_name          = each.key
  alarm_description   = "The relay server has been stopped because it sent more traffic in one ${each.value.window} than the shutoff allows, and infra/relay/aws/turn-on.sh starts it. ${local.playbook}"
  namespace           = "AWS/EC2"
  metric_name         = "NetworkOut"
  dimensions          = { InstanceId = aws_instance.relay.id }
  statistic           = "Sum"
  period              = each.value.period
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = local.shutoff_bytes
  treat_missing_data  = "notBreaching"
  alarm_actions = [
    aws_sns_topic.alarms.arn,
    "arn:aws:automate:${data.aws_region.current.region}:ec2:stop",
  ]
}
