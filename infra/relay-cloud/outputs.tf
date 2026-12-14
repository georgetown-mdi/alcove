output "relay_address" {
  description = "The relay's Elastic IP: the value relay_record_address normally holds."
  value       = aws_eip.relay.public_ip
}

output "relay_instance_id" {
  description = "The relay instance, for an SSM session."
  value       = aws_instance.relay.id
}
