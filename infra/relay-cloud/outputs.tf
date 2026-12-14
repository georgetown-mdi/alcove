output "relay_address" {
  description = "The relay's Elastic IP: the value the cut-over sets relay_record_address to."
  value       = aws_eip.relay.public_ip
}

output "relay_instance_id" {
  description = "The relay instance, for an SSM session."
  value       = aws_instance.relay.id
}
