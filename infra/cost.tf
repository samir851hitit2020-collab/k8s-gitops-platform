# Stops the instance every night so a forgotten server doesn't burn credits.
resource "aws_iam_role" "scheduler" {
  count = var.auto_stop_cron == "" ? 0 : 1
  name  = "k8s-gitops-auto-stop"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "scheduler.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  count = var.auto_stop_cron == "" ? 0 : 1
  role  = aws_iam_role.scheduler[0].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "ec2:StopInstances", Resource = aws_instance.node.arn }]
  })
}

resource "aws_scheduler_schedule" "auto_stop" {
  count                        = var.auto_stop_cron == "" ? 0 : 1
  name                         = "k8s-gitops-auto-stop"
  schedule_expression          = var.auto_stop_cron
  schedule_expression_timezone = var.auto_stop_timezone
  flexible_time_window { mode = "OFF" }
  target {
    arn      = "arn:aws:scheduler:::aws-sdk:ec2:stopInstances"
    role_arn = aws_iam_role.scheduler[0].arn
    input    = jsonencode({ InstanceIds = [aws_instance.node.id] })
  }
}

resource "aws_budgets_budget" "monthly" {
  name         = "k8s-gitops-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.alert_email]
  }
}
