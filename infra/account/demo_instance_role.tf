# The demo box's role: administration over SSM and nothing else
# (infra/relay/aws/provision.md, The demo box). Its trust and its deny on
# parameter reads are the relay instance role's.

resource "aws_iam_role" "demo_instance" {
  name               = "alcove-demo-instance"
  description        = "The demo SFTP server's role: SSM administration."
  assume_role_policy = data.aws_iam_policy_document.relay_instance_trust.json
}

resource "aws_iam_role_policy_attachment" "demo_instance_ssm" {
  role       = aws_iam_role.demo_instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "demo_instance_deny_parameter_reads" {
  name   = "deny-parameter-reads"
  role   = aws_iam_role.demo_instance.id
  policy = data.aws_iam_policy_document.relay_instance_deny_parameter_reads.json
}

resource "aws_iam_instance_profile" "demo_instance" {
  name = "alcove-demo-instance"
  role = aws_iam_role.demo_instance.name
}
