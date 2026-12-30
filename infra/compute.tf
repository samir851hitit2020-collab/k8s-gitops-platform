data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id"
}

resource "aws_iam_role" "node" {
  name = "k8s-gitops-node"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "ec2.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.node.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "node" {
  name = "k8s-gitops-node"
  role = aws_iam_role.node.name
}

locals {
  repo_root = "${path.module}/.."
  user_data = <<-EOT
    #cloud-config
    write_files:
      - path: /opt/platform/bootstrap.sh
        permissions: "0700"
        encoding: b64
        content: ${base64encode(file("${local.repo_root}/bootstrap/bootstrap.sh"))}
      - path: /opt/platform/argocd-values.yaml
        permissions: "0600"
        encoding: b64
        content: ${base64encode(file("${local.repo_root}/bootstrap/argocd-values.yaml"))}
      - path: /opt/platform/root.yaml
        permissions: "0600"
        encoding: b64
        content: ${base64encode(file("${local.repo_root}/gitops/root.yaml"))}
    runcmd:
      - [bash, /opt/platform/bootstrap.sh]
  EOT
}

resource "aws_instance" "node" {
  ami                    = data.aws_ssm_parameter.ubuntu.value
  instance_type          = var.instance_type
  subnet_id              = aws_subnet.public.id
  vpc_security_group_ids = [aws_security_group.node.id]
  iam_instance_profile   = aws_iam_instance_profile.node.name
  user_data              = local.user_data

  metadata_options {
    http_tokens                 = "required" # IMDSv2 only
    http_put_response_hop_limit = 1          # pods can't reach the instance role credentials
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = var.root_volume_gb
    encrypted   = true
  }

  lifecycle {
    # Bootstrap runs only on first boot; later edits must not replace the server and wipe the cluster.
    ignore_changes = [ami, user_data]
  }

  tags = { Name = "k8s-gitops-node" }
}

# Fixed IP so the app URL (and its TLS certificate) survives stop/start.
resource "aws_eip" "node" {
  domain = "vpc"
  tags   = { Name = "k8s-gitops" }
}

resource "aws_eip_association" "node" {
  instance_id   = aws_instance.node.id
  allocation_id = aws_eip.node.id
}
