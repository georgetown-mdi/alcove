output "state_bucket_name" {
  description = "The bucket every root's backend.hcl names."
  value       = aws_s3_bucket.state.bucket
}

output "plan_role_arn" {
  description = "AWS_ROLE_ARN of the GitHub environments infra-plan and infra-drift."
  value       = aws_iam_role.plan.arn
}

output "relay_apply_role_arn" {
  description = "AWS_ROLE_ARN of the GitHub environment infra-relay-apply."
  value       = aws_iam_role.relay_apply.arn
}

output "hosted_apply_role_arn" {
  description = "AWS_ROLE_ARN of the GitHub environment infra-hosted-apply."
  value       = aws_iam_role.hosted_apply.arn
}

output "relay_instance_role_arn" {
  description = "The relay instance's role, which its instance profile alcove-relay-instance holds."
  value       = aws_iam_role.relay_instance.arn
}
