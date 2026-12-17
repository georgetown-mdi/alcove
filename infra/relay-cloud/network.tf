# The relay's own network: one VPC with one public subnet, IPv4 only.

resource "aws_vpc" "relay" {
  cidr_block = "10.0.0.0/16"
}

resource "aws_subnet" "public" {
  vpc_id     = aws_vpc.relay.id
  cidr_block = "10.0.0.0/24"
}

resource "aws_internet_gateway" "relay" {
  vpc_id = aws_vpc.relay.id
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.relay.id
}

resource "aws_route" "public_default" {
  route_table_id         = aws_route_table.public.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.relay.id
}

resource "aws_route_table_association" "public" {
  subnet_id      = aws_subnet.public.id
  route_table_id = aws_route_table.public.id
}

# infra/relay/aws/provision.md, Ports. 443, UDP 3478 and the UDP range are open
# to every address; the network has no IPv6, so no ::/0 rule.
resource "aws_security_group" "relay" {
  name        = "alcove-relay"
  description = "The relay: TURNS and the front on 443, the UDP relay range"
  vpc_id      = aws_vpc.relay.id
}

resource "aws_vpc_security_group_ingress_rule" "front" {
  security_group_id = aws_security_group.relay.id
  description       = "The 443 front"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "relay_range" {
  security_group_id = aws_security_group.relay.id
  description       = "The UDP relay range"
  ip_protocol       = "udp"
  from_port         = 49152
  to_port           = 49200
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "stun" {
  security_group_id = aws_security_group.relay.id
  description       = "STUN over UDP"
  ip_protocol       = "udp"
  from_port         = 3478
  to_port           = 3478
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "broker" {
  security_group_id = aws_security_group.relay.id
  description       = "The broker front, for clients that still name 8443"
  ip_protocol       = "tcp"
  from_port         = 8443
  to_port           = 8443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "ssh" {
  for_each = toset(var.ssh_source_cidrs)

  security_group_id = aws_security_group.relay.id
  description       = "Administration"
  ip_protocol       = "tcp"
  from_port         = 22
  to_port           = 22
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_ingress_rule" "registrar_port" {
  for_each = toset(var.registrar_port_source_cidrs)

  security_group_id = aws_security_group.relay.id
  description       = "The registrar port"
  ip_protocol       = "tcp"
  from_port         = var.registrar_port
  to_port           = var.registrar_port
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.relay.id
  description       = "Unrestricted outbound"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}
