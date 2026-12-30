# GitOps Kubernetes Platform on AWS

A task-processing app (React, Node.js API, queue worker) running on Kubernetes on EC2. It's deployed with **Argo CD (GitOps)**, released to production as a **canary with automatic rollback** (Argo Rollouts + Prometheus), autoscaled on queue length with **KEDA**, and monitored with **Prometheus, Grafana and Loki**. All infrastructure is **Terraform**.

**Stack:** Kubernetes (k3s) · Argo CD · Argo Rollouts · KEDA · RabbitMQ · PostgreSQL · Prometheus · Grafana · Loki · Alloy · cert-manager · Traefik · Helm · Terraform · AWS (VPC, EC2, IAM, SSM, EventBridge Scheduler, Budgets) · GitHub Actions · GHCR · Trivy · TypeScript · React

## Architecture

```mermaid
flowchart LR
  dev[Developer] -->|git push| GH[GitHub repo]
  GH -->|apps/** changed| CI[GitHub Actions<br/>test, build, Trivy scan]
  CI -->|push images| GHCR[(GHCR)]
  CI -->|commit new tag to gitops/envs/dev| GH
  GH -->|manual Promote workflow| GH

  subgraph AWS["AWS ap-south-1 · VPC · EC2 m7i-flex.large"]
    subgraph K3S["k3s cluster"]
      ARGO[Argo CD] -->|sync| DEVNS[tasks-dev]
      ARGO -->|sync| PRODNS[tasks-prod]
      T[Traefik ingress<br/>TLS via cert-manager] --> WEB[web] & API[api · Rollout canary]
      API --> PG[(PostgreSQL)]
      API -->|publish| MQ[(RabbitMQ)]
      MQ -->|consume| W[worker]
      KEDA[KEDA] -.->|scale 0..N on queue length| W
      PROM[Prometheus] -.->|scrape| API & W & MQ
      ROLL[Argo Rollouts] -.->|canary analysis query| PROM
      ALLOY[Alloy] -->|pod logs| LOKI[Loki]
      GRAF[Grafana] --> PROM & LOKI
    end
  end
  ARGO -->|pull desired state| GH
  K3S -->|pull images| GHCR
  user[User] -->|HTTPS| T
  you[Admin] -->|SSM port-forward| ARGO & GRAF
```

## Release flow

1. Push code under `apps/`. **Release to dev** runs tests, builds amd64 images, scans them with Trivy (fails on fixable CRITICAL CVEs), pushes to GHCR, and commits the new `sha-xxxxxxx` tag to `gitops/envs/dev/values.yaml`.
2. Argo CD sees the commit and deploys dev. Nothing in CI has cluster credentials (pull-based GitOps).
3. Run **Promote dev to prod** (manual). It copies the dev tags into `gitops/envs/prod/values.yaml`.
4. Prod `api` is an Argo Rollout: 25% canary → Prometheus analysis → 50% → pause → analysis → 100%. The analysis measures the success rate of **only the canary pods** (via the `rollouts-pod-template-hash` label). Below 95%, the rollout aborts and traffic stays on the stable version.
5. Rolling back is `git revert`.

## Demos

| Demo | Command | What you see |
|---|---|---|
| Automatic canary rollback | `make demo-bad-release`, commit, push | Canary pod returns 50% errors, analysis fails, rollout aborts. Grafana's "5xx rate by pod version" shows only the canary hash failing. |
| Queue autoscaling | `make demo-load` | 100 tasks queued, KEDA scales workers 0 → 4, queue drains, workers scale back to 0 after 60 s. |
| Retries and DLQ | set `worker.failRate: "1"` in an env file and push | Each task is retried 3 times with a 5 s delay, then lands in `tasks.dlq` and the `TasksInDeadLetterQueue` alert fires. |
| Self-healing | `kubectl delete deploy web -n tasks-prod` | Argo CD recreates it within seconds. |

## Security

- Only ports 80/443 are open. No SSH: admin access goes through **SSM Session Manager**, and Argo CD, Grafana and the Rollouts dashboard are reachable only through SSM port-forwarding.
- IMDSv2 only, with hop limit 1, so pods can't read the instance role credentials. The role only allows SSM.
- Secrets are generated on the node at first boot and never stored in git.
- Containers run as non-root with read-only root filesystems and all Linux capabilities dropped.
- **NetworkPolicies**: default-deny ingress; Postgres and RabbitMQ accept connections only from the api and worker (and KEDA for queue length).
- Traefik rate limiting on the public API (20 req/s per IP).
- All GitHub Actions are pinned to commit SHAs. Trivy is pinned to versions confirmed safe after the March 2026 supply-chain incident ([GHSA-69fq-xp46-6x23](https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23)).

## Cost

Runs on one `m7i-flex.large` (2 vCPU, 8 GiB, Free plan eligible). It's charged to AWS Free plan credits while running. EventBridge Scheduler stops it every night at 23:00 IST, and a monthly budget alert emails at 80%. `make stop` stops compute billing; `make down` deletes everything. EKS was not used because its control plane alone costs about $73/month.

## Design decisions

| Decision | Why |
|---|---|
| k3s instead of kubeadm or EKS | Certified Kubernetes with a ~500 MB control plane, so the full stack fits on one 8 GiB node. The Helm chart and Argo CD apps would run unchanged on EKS. |
| Canary by replica count | No service mesh on a single node; 4 replicas give 25%/50% steps. With Traefik weighted routing or Istio, the same Rollout can use exact traffic percentages. |
| RabbitMQ with a TTL retry queue | Delayed retries without plugins; the DLQ is a plain queue that's easy to alert on. |
| Image tags in git, not `latest` | Every deployed version is a commit, so deploys are auditable and reversible. |
| Elastic IP + sslip.io | Stable hostname and a real Let's Encrypt certificate without buying a domain. |

## Run it

Prerequisites: AWS CLI v2 with the Session Manager plugin, Terraform ≥ 1.6, an AWS profile named `cv-project`.

```bash
cp infra/example.tfvars infra/terraform.tfvars   # set alert_email
make init && make up          # ~3 min; then first boot installs k3s and Argo CD (~5 min)
make set-host                 # writes the sslip.io hostnames, then commit + push
make bootstrap-log            # watch first boot
make passwords                # Argo CD and Grafana admin passwords
make argocd                   # http://localhost:8080
make grafana                  # http://localhost:3000  (dashboard: Task Platform)
make stop / make start
make down                     # delete everything
```

## Layout

```
apps/            api, worker, web (TypeScript) with Dockerfiles and unit tests
charts/          Helm chart: Rollout, AnalysisTemplate, KEDA ScaledObject, ServiceMonitors, alerts, NetworkPolicies
gitops/root.yaml app of apps
gitops/apps/     Argo CD Applications (platform components + tasks-dev, tasks-prod)
gitops/envs/     per-environment values (image tags live here)
gitops/platform/ ClusterIssuer, Traefik middlewares, Grafana dashboard
bootstrap/       first-boot script and Argo CD values (embedded in EC2 user data)
infra/           Terraform: VPC, EC2, IAM, SSM, Elastic IP, auto-stop schedule, budget
```
