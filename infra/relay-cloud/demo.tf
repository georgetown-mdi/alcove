# The demo SFTP server (infra/relay/aws/provision.md, The demo box), on a
# network of its own, apart from the relay's. The network is always declared and
# costs nothing; the instance is declared only while demo_box is true, since its
# role is infra/account's and has to exist first.

resource "aws_vpc" "demo" {
  cidr_block = "10.1.0.0/24"
}

# The subnet assigns the public address, not the instance:
# associate_public_ip_address reads as false on a stopped instance, and a plan
# would then replace it. The zone is the relay's, which offers a t4g.nano.
resource "aws_subnet" "demo" {
  vpc_id                  = aws_vpc.demo.id
  availability_zone       = aws_subnet.public.availability_zone
  cidr_block              = "10.1.0.0/24"
  map_public_ip_on_launch = true
}

resource "aws_internet_gateway" "demo" {
  vpc_id = aws_vpc.demo.id
}

resource "aws_route_table" "demo" {
  vpc_id = aws_vpc.demo.id
}

resource "aws_route" "demo_default" {
  route_table_id         = aws_route_table.demo.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.demo.id
}

resource "aws_route_table_association" "demo" {
  subnet_id      = aws_subnet.demo.id
  route_table_id = aws_route_table.demo.id
}

resource "aws_security_group" "demo" {
  name        = "sftp-demo"
  description = "The demo SFTP server: TCP 22 from any address"
  vpc_id      = aws_vpc.demo.id
}

resource "aws_vpc_security_group_ingress_rule" "demo_sftp" {
  security_group_id = aws_security_group.demo.id
  description       = "SFTP"
  ip_protocol       = "tcp"
  from_port         = 22
  to_port           = 22
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "demo_all" {
  security_group_id = aws_security_group.demo.id
  description       = "Unrestricted outbound"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

data "aws_iam_instance_profile" "demo" {
  count = var.demo_box ? 1 : 0

  name = "alcove-demo-instance"
}

# No key pair: it is administered over SSM. infra/relay/aws/demo-up.sh and
# demo-down.sh find it by its Name and alcove:root tags.
resource "aws_instance" "demo" {
  count = var.demo_box ? 1 : 0

  ami                    = data.aws_ssm_parameter.al2023_arm64.insecure_value
  instance_type          = "t4g.nano"
  iam_instance_profile   = data.aws_iam_instance_profile.demo[0].name
  subnet_id              = aws_subnet.demo.id
  vpc_security_group_ids = [aws_security_group.demo.id]

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    encrypted   = true
  }

  # Swap for dnf, as the relay has. bootcmd runs at every boot, where a
  # user-data script runs once and the stop below can interrupt it.
  user_data = <<-EOT
    #cloud-config
    bootcmd:
      - swapon /swapfile || { fallocate -l 2048M /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile; }
  EOT

  tags = {
    Name = "sftp-demo"
  }

  # A new AMI release would otherwise replace the box, and its accounts with
  # it, and a user-data edit would stop it.
  lifecycle {
    ignore_changes = [ami, user_data]
  }
}

# Stops the instance once, when it is created. ignore_changes leaves it to
# demo-up.sh and demo-down.sh after that.
resource "aws_ec2_instance_state" "demo" {
  count = var.demo_box ? 1 : 0

  instance_id = aws_instance.demo[0].id
  state       = "stopped"

  lifecycle {
    ignore_changes = [state]
  }
}
