locals {
  github_oidc_host = "token.actions.githubusercontent.com"
  # The repository as GitHub's immutable subject format names it, each name
  # followed by its numeric id (README.md, Credentials).
  github_repository = "georgetown-mdi@50965319/alcove@1011394533"

  # The GitHub environments whose jobs may assume each role. A job's token
  # names its environment in the sub claim, and each environment's protection
  # rules decide which jobs run in it (README.md, Credentials).
  github_role_environments = {
    plan         = ["infra-plan", "infra-drift"]
    relay_apply  = ["infra-relay-apply"]
    hosted_apply = ["infra-hosted-apply"]
  }

  # The longest a role session lasts, in seconds; AWS's minimum for a role.
  github_role_session_seconds = 3600
}

# No thumbprint: AWS's IAM documentation states that it validates GitHub's
# tokens against its own trusted certificate authorities.
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://${local.github_oidc_host}"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "github_trust" {
  for_each = local.github_role_environments

  statement {
    sid     = "GitHubEnvironment"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:sub"
      values   = [for environment in each.value : "repo:${local.github_repository}:environment:${environment}"]
    }
  }
}
