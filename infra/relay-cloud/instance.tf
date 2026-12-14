# The relay instance (infra/relay/aws/provision.md, The instance). Its role and
# instance profile are infra/account's; this root creates no IAM resource.

data "aws_ssm_parameter" "al2023_arm64" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

data "aws_iam_instance_profile" "relay" {
  name = "alcove-relay-instance"
}

# The instance's primary interface, made before it so the Elastic IP is
# associated before first boot, when the user-data reaches the internet.
# It outlives an instance replacement, and the address with it.
resource "aws_network_interface" "relay" {
  subnet_id       = aws_subnet.public.id
  security_groups = [aws_security_group.relay.id]
}

resource "aws_eip" "relay" {
  domain            = "vpc"
  network_interface = aws_network_interface.relay.id

  # The VPC needs its gateway attached before an address can be associated.
  depends_on = [aws_internet_gateway.relay]

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_instance" "relay" {
  ami                  = data.aws_ssm_parameter.al2023_arm64.insecure_value
  instance_type        = "t4g.nano"
  iam_instance_profile = data.aws_iam_instance_profile.relay.name

  primary_network_interface {
    network_interface_id = aws_network_interface.relay.id
  }

  # IMDSv2 only, one hop (provision.md, User-data): a TURN allocation toward
  # the metadata address is what turnserver.conf's denied-peer-ip refuses.
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    encrypted   = true
  }

  # A t4g.nano without swap OOM-kills dnf; infra/relay/install.sh keeps this swapfile.
  user_data = <<-EOT
    #!/bin/bash
    set -euo pipefail
    if [ ! -e /swapfile ] && ! grep -qs '^/swapfile[[:space:]]' /etc/fstab; then
      ROOT_FREE_MB="$(df -BM --output=avail / | tail -1 | tr -dc 0-9 || true)"
      SWAPFILE_MB=
      if [ -z "$ROOT_FREE_MB" ]; then
        :
      elif [ "$ROOT_FREE_MB" -ge 4096 ]; then
        SWAPFILE_MB=2048
      elif [ "$ROOT_FREE_MB" -ge 2560 ]; then
        SWAPFILE_MB=1024
      fi
      if [ -n "$SWAPFILE_MB" ]; then
        SWAPFILE_STATUS=0
        if fallocate -l "$SWAPFILE_MB"M /swapfile && chmod 600 /swapfile && mkswap /swapfile > /dev/null; then
          if ! swapon -p 10 /swapfile; then
            rm -f /swapfile
            { dd if=/dev/zero of=/swapfile bs=1M count="$SWAPFILE_MB" oflag=direct status=none \
                && chmod 600 /swapfile && mkswap /swapfile > /dev/null && swapon -p 10 /swapfile; } \
              || SWAPFILE_STATUS=$?
          fi
        else
          SWAPFILE_STATUS=1
        fi
        if [ "$SWAPFILE_STATUS" = 0 ]; then
          if [ -s /etc/fstab ] && [ -n "$(tail -c 1 /etc/fstab)" ]; then
            printf '\n' >> /etc/fstab
          fi
          printf '/swapfile none swap defaults,pri=10 0 0\n' >> /etc/fstab
        else
          rm -f /swapfile
        fi
      fi
    fi
  EOT

  # A new AMI release or a user-data edit would otherwise replace or stop the
  # running relay. Relaunching is a deliberate `tofu apply -replace`.
  lifecycle {
    ignore_changes = [ami, user_data]
  }

  depends_on = [aws_eip.relay, aws_route.public_default, aws_route_table_association.public]
}
