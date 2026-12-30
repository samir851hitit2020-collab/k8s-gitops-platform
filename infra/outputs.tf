output "instance_id" { value = aws_instance.node.id }
output "public_ip" { value = aws_eip.node.public_ip }
output "prod_url" { value = "https://tasks.${replace(aws_eip.node.public_ip, ".", "-")}.sslip.io" }
output "dev_url" { value = "https://dev.${replace(aws_eip.node.public_ip, ".", "-")}.sslip.io" }
