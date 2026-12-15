#!/usr/bin/env bash
# Run on the host from a timer. Never mount the Docker socket in a web service.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .deploy/stats
dc=(docker compose --env-file .env.prod -f docker-compose.prod.yml)
out=.deploy/stats/portal.prom
tmp=$(mktemp .deploy/stats/stats.XXXXXX)
trap 'rm -f "$tmp"' EXIT
for service in api worker quiz-worker web redis; do
  id=$("${dc[@]}" ps -q "$service")
  [[ -n "$id" ]] || continue
  docker stats --no-stream --format '{{.CPUPerc}} {{.MemUsage}}' "$id" |
    awk -v service="$service" '
    {
      cpu=$1+0
      factor=($2~/GiB$/?1073741824:($2~/MiB$/?1048576:($2~/KiB$/?1024:1)))
      printf "portal_container_cpu_percent{service=\"%s\"} %.3f\n",service,cpu
      printf "portal_container_memory_bytes{service=\"%s\"} %.0f\n",service,($2+0)*factor
    }' >> "$tmp"
done
date +portal_container_sample_seconds\ %s >> "$tmp"
chmod 644 "$tmp"
mv "$tmp" "$out"
