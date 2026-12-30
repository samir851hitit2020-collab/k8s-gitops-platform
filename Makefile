# Day-to-day commands. Needs: terraform, aws CLI v2 + session-manager-plugin, profile "cv-project".
PROFILE ?= cv-project
REGION  ?= ap-south-1
TF      := terraform -chdir=infra
AWS     := aws --profile $(PROFILE) --region $(REGION)
ID       = $(shell $(TF) output -raw instance_id)
IP       = $(shell $(TF) output -raw public_ip)
HOSTIP   = $(subst .,-,$(IP))

.PHONY: help init plan up down start stop status shell bootstrap-log pods passwords argocd grafana rollouts set-host demo-bad-release demo-fix demo-load

help: ## List commands
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-18s %s\n", $$1, $$2}'

# ---------- Infrastructure ----------
init: ## terraform init
	$(TF) init

plan: ## Show what Terraform would change
	$(TF) plan

up: ## Create VPC, EC2 (k3s + Argo CD bootstrap), schedule and budget
	$(TF) apply

down: ## Delete everything in AWS
	$(TF) destroy

start: ## Start the EC2 instance
	$(AWS) ec2 start-instances --instance-ids $(ID) --query 'StartingInstances[0].CurrentState.Name' --output text

stop: ## Stop the EC2 instance (stops compute billing)
	$(AWS) ec2 stop-instances --instance-ids $(ID) --query 'StoppingInstances[0].CurrentState.Name' --output text

status: ## Instance state and URLs
	@$(AWS) ec2 describe-instances --instance-ids $(ID) --query 'Reservations[0].Instances[0].State.Name' --output text
	@echo "prod: https://tasks.$(HOSTIP).sslip.io"
	@echo "dev:  https://dev.$(HOSTIP).sslip.io"

set-host: ## Write the sslip.io hostnames for this IP into the env values (then commit + push)
	sed -i 's|^  host: .*|  host: dev.$(HOSTIP).sslip.io|' gitops/envs/dev/values.yaml
	sed -i 's|^  host: .*|  host: tasks.$(HOSTIP).sslip.io|' gitops/envs/prod/values.yaml
	@git diff --stat gitops/envs
	@echo "Now: git commit -am 'set hostnames' && git push"

# ---------- Access (SSM only, no SSH) ----------
shell: ## Shell on the node
	$(AWS) ssm start-session --target $(ID)

bootstrap-log: ## Follow the first-boot bootstrap log
	$(AWS) ssm start-session --target $(ID) --document-name AWS-StartInteractiveCommand --parameters '{"command":["sudo tail -n 50 -f /var/log/platform-bootstrap.log"]}'

pods: ## kubectl get pods in all namespaces
	$(AWS) ssm start-session --target $(ID) --document-name AWS-StartInteractiveCommand --parameters '{"command":["sudo k3s kubectl get pods -A"]}'

passwords: ## Print Argo CD and Grafana admin passwords (only in your terminal)
	$(AWS) ssm start-session --target $(ID) --document-name AWS-StartInteractiveCommand --parameters '{"command":["sudo sh -c \"echo argocd admin: $$(k3s kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath={.data.password} | base64 -d); echo grafana admin: $$(k3s kubectl -n monitoring get secret grafana-admin -o jsonpath={.data.admin-password} | base64 -d)\""]}'

argocd: ## Argo CD UI on http://localhost:8080
	$(AWS) ssm start-session --target $(ID) --document-name AWS-StartPortForwardingSession --parameters '{"portNumber":["30080"],"localPortNumber":["8080"]}'

grafana: ## Grafana on http://localhost:3000
	$(AWS) ssm start-session --target $(ID) --document-name AWS-StartPortForwardingSession --parameters '{"portNumber":["30300"],"localPortNumber":["3000"]}'

rollouts: ## Argo Rollouts dashboard on http://localhost:3100/rollouts
	$(AWS) ssm start-session --target $(ID) --document-name AWS-StartPortForwardingSession --parameters '{"portNumber":["31000"],"localPortNumber":["3100"]}'

# ---------- Demos (GitOps: edit, commit, push; Argo CD does the rest) ----------
demo-bad-release: ## Make prod API fail 50% of requests -> canary analysis fails -> automatic rollback
	sed -i 's|^  faultRate: .*|  faultRate: "0.5"|' gitops/envs/prod/values.yaml
	@echo "Now: git commit -am 'demo: faulty release' && git push   (watch: make rollouts / make grafana)"

demo-fix: ## Undo the faulty release
	sed -i 's|^  faultRate: .*|  faultRate: "0"|' gitops/envs/prod/values.yaml
	@echo "Now: git commit -am 'demo: fix release' && git push"

demo-load: ## Queue 100 heavy tasks in prod -> KEDA scales workers up, then back to 0
	for i in 1 2; do curl -s -o /dev/null -w "%{http_code}\n" -X POST -H 'content-type: application/json' \
	  -d '{"count":50,"payload":2000000}' https://tasks.$(HOSTIP).sslip.io/api/tasks; done
