#!/usr/bin/env bash
# Runs once on first boot (EC2 user data). Installs k3s and Argo CD, creates secrets, then hands over to GitOps.
set -euo pipefail
exec > >(tee -a /var/log/platform-bootstrap.log) 2>&1
echo "bootstrap start $(date -Is)"

ARGOCD_CHART_VERSION="10.20.15"
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml

# 2 GB swap so a memory spike slows the node instead of killing pods.
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# k3s applies this when it installs Traefik: keep real client IPs (needed for per-IP rate limiting)
# and let app namespaces use the shared middlewares in kube-system.
mkdir -p /var/lib/rancher/k3s/server/manifests
cat > /var/lib/rancher/k3s/server/manifests/traefik-config.yaml <<'YAML'
apiVersion: helm.cattle.io/v1
kind: HelmChartConfig
metadata:
  name: traefik
  namespace: kube-system
spec:
  valuesContent: |-
    service:
      spec:
        externalTrafficPolicy: Local
    providers:
      kubernetesCRD:
        allowCrossNamespace: true
YAML

if ! command -v k3s >/dev/null; then
  curl -sfL https://get.k3s.io | INSTALL_K3S_CHANNEL=stable sh -s - server \
    --write-kubeconfig-mode 600 \
    --kubelet-arg=fail-swap-on=false \
    --tls-san "$(curl -s -H "X-aws-ec2-metadata-token: $(curl -sX PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')" http://169.254.169.254/latest/meta-data/public-ipv4 || echo 127.0.0.1)"
fi
until kubectl get nodes 2>/dev/null | grep -q " Ready"; do sleep 3; done

if ! command -v helm >/dev/null; then
  curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
fi

# Secrets are generated on the server and never stored in git.
rand() { openssl rand -hex 16; }
for ns in tasks-dev tasks-prod; do
  kubectl create namespace "$ns" --dry-run=client -o yaml | kubectl apply -f -
  if ! kubectl -n "$ns" get secret platform-secrets >/dev/null 2>&1; then
    PG=$(rand); RU=tasks; RP=$(rand)
    kubectl -n "$ns" create secret generic platform-secrets \
      --from-literal=POSTGRES_PASSWORD="$PG" \
      --from-literal=RABBITMQ_USER="$RU" \
      --from-literal=RABBITMQ_PASS="$RP" \
      --from-literal=DATABASE_URL="postgres://tasks:${PG}@postgres.${ns}.svc.cluster.local:5432/tasks" \
      --from-literal=AMQP_URL="amqp://${RU}:${RP}@rabbitmq.${ns}.svc.cluster.local:5672/%2F"
  fi
done
kubectl create namespace monitoring --dry-run=client -o yaml | kubectl apply -f -
if ! kubectl -n monitoring get secret grafana-admin >/dev/null 2>&1; then
  kubectl -n monitoring create secret generic grafana-admin --from-literal=admin-user=admin --from-literal=admin-password="$(rand)"
fi

helm repo add argo https://argoproj.github.io/argo-helm >/dev/null
helm repo update >/dev/null
helm upgrade --install argocd argo/argo-cd --version "$ARGOCD_CHART_VERSION" \
  --namespace argocd --create-namespace --wait --timeout 10m \
  -f /opt/platform/argocd-values.yaml

kubectl apply -f /opt/platform/root.yaml
echo "bootstrap done $(date -Is)"
