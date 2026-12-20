# AWS's own role for alarm actions on an instance, AWSServiceRoleForCloudWatchEvents:
# the relay root's shutoff alarms stop the relay server through it
# (infra/relay-cloud/alarms.tf). AWS fixes its name, its permissions and its
# trust. The relay apply role cannot create it, having no IAM write.

resource "aws_iam_service_linked_role" "alarm_actions" {
  aws_service_name = "events.amazonaws.com"
}
