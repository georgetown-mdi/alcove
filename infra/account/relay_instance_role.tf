# The relay instance's role: administration over SSM, and the counts publisher's
# CloudWatch metrics (infra/relay/aws/provision.md, The instance role).

data "aws_iam_policy_document" "relay_instance_trust" {
  statement {
    sid     = "EC2"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "relay_instance" {
  name               = "alcove-relay-instance"
  description        = "The relay instance's role: SSM administration and the counts publisher's metrics."
  assume_role_policy = data.aws_iam_policy_document.relay_instance_trust.json
}

resource "aws_iam_role_policy_attachment" "relay_instance_ssm" {
  role       = aws_iam_role.relay_instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# PutMetricData takes no resource, so the namespace condition is its only
# scope. The role exists before the instance, so unlike the hand-built
# policy it cannot name the instance's ARN.
data "aws_iam_policy_document" "relay_instance_metrics" {
  statement {
    sid       = "PublishRelayCounts"
    effect    = "Allow"
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = ["Alcove/Relay"]
    }
  }
}

resource "aws_iam_role_policy" "relay_instance_metrics" {
  name   = "publish-relay-counts"
  role   = aws_iam_role.relay_instance.id
  policy = data.aws_iam_policy_document.relay_instance_metrics.json
}

resource "aws_iam_instance_profile" "relay_instance" {
  name = "alcove-relay-instance"
  role = aws_iam_role.relay_instance.name
}
