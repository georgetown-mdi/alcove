# infra/hosted declares Cloudflare resources only, so its apply role reaches
# its own state in this account and nothing else.

data "aws_iam_policy_document" "hosted_apply" {
  statement {
    sid       = "ReadWriteHostedState"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = [local.state_object_arns.hosted]
  }

  statement {
    sid       = "LockHostedState"
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = [local.lock_object_arns.hosted]
  }

  statement {
    sid       = "ListHostedStatePrefix"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [local.state_bucket_arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["${local.state_prefixes.hosted}*"]
    }
  }
}

resource "aws_iam_role" "hosted_apply" {
  name                 = "alcove-hosted-apply"
  description          = "Applies infra/hosted from GitHub Actions: reads and writes its state only."
  assume_role_policy   = data.aws_iam_policy_document.github_trust["hosted_apply"].json
  max_session_duration = local.github_role_session_seconds
}

resource "aws_iam_role_policy" "hosted_apply" {
  name   = "hosted-apply"
  role   = aws_iam_role.hosted_apply.id
  policy = data.aws_iam_policy_document.hosted_apply.json
}
