variable "aws_profile" {
  type    = string
  default = "cv-project"
}

variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "instance_type" {
  type        = string
  default     = "m7i-flex.large" # 2 vCPU, 8 GiB, Free plan eligible
  description = "EC2 type for the single-node k3s cluster"
}

variable "root_volume_gb" {
  type    = number
  default = 30
}

variable "alert_email" {
  type        = string
  description = "Email for the monthly budget alert"
}

variable "monthly_budget_usd" {
  type    = number
  default = 15
}

variable "auto_stop_cron" {
  type        = string
  default     = "cron(0 23 * * ? *)"
  description = "When to stop the instance every day (protects credits). Set to \"\" to disable."
}

variable "auto_stop_timezone" {
  type    = string
  default = "Asia/Kolkata"
}
