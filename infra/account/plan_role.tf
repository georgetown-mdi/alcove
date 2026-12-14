# The role pull-request plans and the scheduled drift plan assume. It reads
# the relay and hosted roots' state and the relay's resources, and writes
# nothing: plans run with -lock=false, so it needs no lock object either.

data "aws_iam_policy_document" "plan" {
  source_policy_documents = [data.aws_iam_policy_document.relay_reads.json]

  statement {
    sid       = "ReadWorkloadState"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = [local.state_object_arns.relay, local.state_object_arns.hosted]
  }

  statement {
    sid       = "ListWorkloadStatePrefixes"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [local.state_bucket_arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["${local.state_prefixes.relay}*", "${local.state_prefixes.hosted}*"]
    }
  }
}

resource "aws_iam_role" "plan" {
  name                 = "alcove-infra-plan"
  description          = "Plans infra/relay and infra/hosted from GitHub Actions: reads their state and the relay's resources."
  assume_role_policy   = data.aws_iam_policy_document.github_trust["plan"].json
  max_session_duration = local.github_role_session_seconds
}

resource "aws_iam_role_policy" "plan" {
  name   = "plan"
  role   = aws_iam_role.plan.id
  policy = data.aws_iam_policy_document.plan.json
}
