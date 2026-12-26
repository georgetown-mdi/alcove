locals {
  relay_tag_key   = "alcove:root"
  relay_tag_value = "relay"

  # The relay root's resource types an EC2 change below is held to by tag.
  relay_tagged_ec2_arns = [
    for type in [
      "elastic-ip",
      "instance",
      "internet-gateway",
      "network-interface",
      "route-table",
      "security-group",
      "security-group-rule",
      "subnet",
      "volume",
      "vpc",
    ] : "arn:aws:ec2:*:${var.account_id}:${type}/*"
  ]

  # The EC2 actions that create a relay resource, and so may tag it as they do.
  relay_ec2_create_actions = [
    "ec2:AllocateAddress",
    "ec2:CreateInternetGateway",
    "ec2:CreateNetworkInterface",
    "ec2:CreateRouteTable",
    "ec2:CreateSecurityGroup",
    "ec2:CreateSubnet",
    "ec2:CreateVolume",
    "ec2:CreateVpc",
    "ec2:RunInstances",
  ]

  relay_security_group_rule_actions = [
    "ec2:AuthorizeSecurityGroupEgress",
    "ec2:AuthorizeSecurityGroupIngress",
    "ec2:ModifySecurityGroupRules",
    "ec2:RevokeSecurityGroupEgress",
    "ec2:RevokeSecurityGroupIngress",
    "ec2:UpdateSecurityGroupRuleDescriptionsEgress",
    "ec2:UpdateSecurityGroupRuleDescriptionsIngress",
  ]
}

# The reads a plan or an apply of the relay root makes, shared by the plan
# role and the relay apply role.
data "aws_iam_policy_document" "relay_reads" {
  statement {
    sid       = "DescribeEC2"
    effect    = "Allow"
    actions   = ["ec2:Describe*"]
    resources = ["*"]
  }

  statement {
    sid       = "ReadAmazonLinuxAMIParameters"
    effect    = "Allow"
    actions   = ["ssm:GetParameter", "ssm:GetParameters"]
    resources = ["arn:aws:ssm:*::parameter/aws/service/ami-amazon-linux-latest/*"]
  }

  statement {
    sid     = "ReadInstanceRoles"
    effect  = "Allow"
    actions = ["iam:GetRole", "iam:GetInstanceProfile"]
    resources = [
      aws_iam_role.relay_instance.arn,
      aws_iam_instance_profile.relay_instance.arn,
      aws_iam_role.demo_instance.arn,
      aws_iam_instance_profile.demo_instance.arn,
    ]
  }

  statement {
    sid       = "ReadAlarms"
    effect    = "Allow"
    actions   = ["cloudwatch:DescribeAlarms", "cloudwatch:ListTagsForResource"]
    resources = ["*"]
  }

  statement {
    sid    = "ReadTopics"
    effect = "Allow"
    actions = [
      "sns:GetSubscriptionAttributes",
      "sns:GetTopicAttributes",
      "sns:ListSubscriptionsByTopic",
      "sns:ListTagsForResource",
    ]
    resources = ["*"]
  }
}

data "aws_iam_policy_document" "relay_apply" {
  source_policy_documents = [data.aws_iam_policy_document.relay_reads.json]

  statement {
    sid       = "ReadWriteRelayState"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = [local.state_object_arns.relay]
  }

  statement {
    sid       = "LockRelayState"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = [local.lock_object_arns.relay]
  }

  statement {
    sid       = "ListRelayStatePrefix"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [local.state_bucket_arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["${local.state_prefixes.relay}*"]
    }
  }

  # Creation is held to the account boundary, not a tag: a request-tag
  # condition would only require the label and would not narrow what the role
  # can create. AssociateAddress and DisassociateAddress can name the instance's primary
  # network interface, which RunInstances creates and may leave untagged.
  statement {
    sid       = "CreateRelayEC2Resources"
    effect    = "Allow"
    actions   = concat(local.relay_ec2_create_actions, ["ec2:AssociateAddress", "ec2:DisassociateAddress"])
    resources = ["*"]
  }

  # A tag only as a resource is created, so no existing resource can be
  # tagged into the statement below.
  statement {
    sid       = "TagRelayEC2ResourcesOnCreate"
    effect    = "Allow"
    actions   = ["ec2:CreateTags"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "ec2:CreateAction"
      values = [
        for action in concat(local.relay_ec2_create_actions, ["ec2:AuthorizeSecurityGroupEgress", "ec2:AuthorizeSecurityGroupIngress"]) :
        trimprefix(action, "ec2:")
      ]
    }
  }

  statement {
    sid    = "ChangeRelayEC2Resources"
    effect = "Allow"
    actions = concat(local.relay_security_group_rule_actions, [
      "ec2:AssociateIamInstanceProfile",
      "ec2:AssociateRouteTable",
      "ec2:AssociateSubnetCidrBlock",
      "ec2:AssociateVpcCidrBlock",
      "ec2:AttachInternetGateway",
      "ec2:AttachVolume",
      "ec2:CreateRoute",
      "ec2:CreateTags",
      "ec2:DeleteInternetGateway",
      "ec2:DeleteNetworkInterface",
      "ec2:DeleteRoute",
      "ec2:DeleteRouteTable",
      "ec2:DeleteSecurityGroup",
      "ec2:DeleteSubnet",
      "ec2:DeleteTags",
      "ec2:DeleteVolume",
      "ec2:DeleteVpc",
      "ec2:DetachInternetGateway",
      "ec2:DetachVolume",
      "ec2:DisassociateIamInstanceProfile",
      "ec2:DisassociateRouteTable",
      "ec2:DisassociateSubnetCidrBlock",
      "ec2:DisassociateVpcCidrBlock",
      "ec2:ModifyInstanceAttribute",
      "ec2:ModifyInstanceCreditSpecification",
      "ec2:ModifyInstanceMetadataOptions",
      "ec2:ModifyNetworkInterfaceAttribute",
      "ec2:ModifySubnetAttribute",
      "ec2:ModifyVolume",
      "ec2:ModifyVpcAttribute",
      "ec2:RebootInstances",
      "ec2:ReleaseAddress",
      "ec2:ReplaceIamInstanceProfileAssociation",
      "ec2:ReplaceRoute",
      "ec2:StartInstances",
      "ec2:StopInstances",
      "ec2:TerminateInstances",
    ])
    resources = local.relay_tagged_ec2_arns

    condition {
      test     = "StringEquals"
      variable = "aws:ResourceTag/${local.relay_tag_key}"
      values   = [local.relay_tag_value]
    }
  }

  # A rule created with tags is a resource of its own in the request, with no
  # tag yet; the security group it is in is held to the tag above.
  statement {
    sid       = "ChangeRelaySecurityGroupRules"
    effect    = "Allow"
    actions   = local.relay_security_group_rule_actions
    resources = ["arn:aws:ec2:*:${var.account_id}:security-group-rule/*"]
  }

  statement {
    sid       = "PassInstanceRoles"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.relay_instance.arn, aws_iam_role.demo_instance.arn]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ec2.amazonaws.com"]
    }
  }

  statement {
    sid    = "ManageAlarms"
    effect = "Allow"
    actions = [
      "cloudwatch:DeleteAlarms",
      "cloudwatch:PutMetricAlarm",
      "cloudwatch:TagResource",
      "cloudwatch:UntagResource",
    ]
    resources = ["arn:aws:cloudwatch:*:${var.account_id}:alarm:alcove-relay-*"]
  }

  statement {
    sid    = "ManageTopics"
    effect = "Allow"
    actions = [
      "sns:CreateTopic",
      "sns:DeleteTopic",
      "sns:SetSubscriptionAttributes",
      "sns:SetTopicAttributes",
      "sns:Subscribe",
      "sns:TagResource",
      "sns:Unsubscribe",
      "sns:UntagResource",
    ]
    resources = ["arn:aws:sns:*:${var.account_id}:alcove-relay-*"]
  }
}

resource "aws_iam_role" "relay_apply" {
  name                 = "alcove-relay-apply"
  description          = "Applies infra/relay from GitHub Actions: its state and the relay's EC2, CloudWatch alarm and SNS resources. No IAM write."
  assume_role_policy   = data.aws_iam_policy_document.github_trust["relay_apply"].json
  max_session_duration = local.github_role_session_seconds
}

resource "aws_iam_role_policy" "relay_apply" {
  name   = "relay-apply"
  role   = aws_iam_role.relay_apply.id
  policy = data.aws_iam_policy_document.relay_apply.json
}
