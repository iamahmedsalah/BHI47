#!/usr/bin/env bash
# Deploy the checked-out, reviewed commit. Single replicas briefly restart.
# Usage: bash deploy/deploy.sh [--rollback | --snapshot ARCHIVE_SHA256]
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $# -eq 0 || ( $# -eq 1 && "$1" == --rollback ) ||
   ( $# -eq 2 && "$1" == --snapshot && "$2" =~ ^[0-9a-f]{64}$ ) ]] || {
  echo 'Usage: bash deploy/deploy.sh [--rollback | --snapshot ARCHIVE_SHA256]' >&2; exit 1;
}
[[ -f .env.prod ]] || { echo '.env.prod is required' >&2; exit 1; }
mkdir -p .deploy
if [[ "${DEPLOY_CHECKOUT_LOCKED:-}" != 1 ]]; then
  exec 8>.deploy/checkout.lock
  flock -n 8 || { echo 'Another checkout/deployment is running' >&2; exit 1; }
fi
exec 9>.deploy/deploy.lock
flock -n 9 || { echo 'Another deployment is running' >&2; exit 1; }
project_dir=$PWD
compose=(docker compose --project-directory "$project_dir" --env-file "$project_dir/.env.prod")
manifest() { printf '%s/.deploy/releases/%s/compose.yml' "$project_dir" "$1"; }

remember_topology() {
  local tag=$1 source=$2 file
  file=$(manifest "$tag")
  mkdir -p "$(dirname "$file")"
  if [[ -f "$file" ]]; then
    cmp -s "$source" "$file" || { echo "Compose differs from recorded release $tag" >&2; return 1; }
  else
    cp "$source" "$file.tmp"
    mv "$file.tmp" "$file"
  fi
}

ensure_topology() {
  local tag=$1 file
  file=$(manifest "$tag")
  [[ -f "$file" ]] && return 0
  mkdir -p "$(dirname "$file")"
  if ! git show "$tag:docker-compose.prod.yml" > "$file.tmp"; then
    rm -f "$file.tmp"
    echo "Missing verified Compose for release $tag. Restore it before deployment." >&2
    return 1
  fi
  mv "$file.tmp" "$file"
}

verify_release_images() {
  local tag=$1 service expected actual file
  file="$(dirname "$(manifest "$tag")")/images"
  [[ -f "$file" ]] || return 0
  while read -r service expected; do
    actual=$(docker image inspect --format '{{.Id}}' "student-portal-${service}:${tag}")
    [[ "$actual" == "$expected" ]] || { echo "Image mismatch for $service/$tag" >&2; return 1; }
  done < "$file"
}
record_release_images() {
  local tag=$1 service image_id file
  file="$(dirname "$(manifest "$tag")")/images"
  if [[ -f "$file" ]]; then verify_release_images "$tag"; return; fi
  for service in api web; do
    image_id=$(docker image inspect --format '{{.Id}}' "student-portal-${service}:${tag}") || return 1
    [[ -n "$image_id" ]] || return 1
    printf '%s %s\n' "$service" "$image_id"
  done > "$file.tmp"
  mv "$file.tmp" "$file"
}

previous=$(cat .deploy/current-release 2>/dev/null || true)
[[ -z "$previous" || "$previous" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || {
  echo 'Invalid recorded release SHA' >&2; exit 1;
}
if [[ "${1:-}" == --rollback ]]; then
  release=$(cat .deploy/previous-release)
elif [[ "${1:-}" == --snapshot ]]; then
  # The archive checksum must be verified before extraction (see the VPS guide).
  release="$2"
else
  if ! git diff --quiet || ! git diff --cached --quiet; then
    echo 'Commit or stash tracked changes before deploying' >&2; exit 1;
  fi
  [[ -z "$(git ls-files --others --exclude-standard)" ]] || {
    echo 'Commit or remove untracked files before deploying (keep secrets ignored)' >&2; exit 1;
  }
  release=$(git rev-parse HEAD)
fi
[[ "$release" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || { echo 'Invalid release SHA' >&2; exit 1; }
if [[ -n "$previous" ]]; then
  ensure_topology "$previous"
  record_release_images "$previous"
fi
if [[ "${1:-}" == --rollback ]]; then
  ensure_topology "$release"
  record_release_images "$release"
else
  remember_topology "$release" docker-compose.prod.yml
  verify_release_images "$release"
fi
export RELEASE_TAG="$release"
dc=("${compose[@]}" -f "$(manifest "$release")")
"${dc[@]}" config --quiet
services=$("${dc[@]}" config --services)
mapfile -t deployed_services <<< "$services"
if [[ "${1:-}" != --rollback ]]; then
  if [[ "${VPS_USE_PREBUILT_IMAGES:-0}" == 1 ]]; then
    printf 'Validating CI-built images against VPS public build settings.\n'
    expected=$("${dc[@]}" config --format json | python3 -c '
import hashlib, json, sys
args = json.load(sys.stdin)["services"]["web"]["build"]["args"]
keys = ["NEXT_PUBLIC_API_URL", "NEXT_PUBLIC_GOOGLE_CLIENT_ID", "NEXT_PUBLIC_TURNSTILE_SITE_KEY", "NEXT_PUBLIC_APP_ENV", "NEXT_PUBLIC_APP_VERSION"]
print(hashlib.sha256(("".join(str(args.get(key) or "") + "\n" for key in keys)).encode()).hexdigest())')
    actual=$(docker image inspect --format '{{index .Config.Labels "app.portal.public-config"}}' "student-portal-web:ci-${release}")
    if [[ "$actual" != "$expected" ]]; then
      echo 'CI-built web settings differ from the VPS. Match the GitHub public build variables to .env.prod or disable VPS_PREBUILT_IMAGES.' >&2
      exit 1
    fi
    platform=$(docker version --format '{{.Server.Os}}/{{.Server.Arch}}')
    for service in api web; do
      image_platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "student-portal-${service}:ci-${release}")
      if [[ "$image_platform" != "$platform" ]]; then
        echo "CI-built $service image does not match the VPS platform." >&2
        exit 1
      fi
    done
    for service in api web; do
      if [[ ! -f "$(dirname "$(manifest "$release")")/images" ]]; then
        docker tag "student-portal-${service}:ci-${release}" "student-portal-${service}:${release}"
      fi
    done
  fi
  # Sequential builds reduce peak RAM on a single VPS.
  for service in api web; do
    if ! docker image inspect "student-portal-${service}:${release}" > /dev/null 2>&1; then
      "${dc[@]}" build "$service"
    fi
  done
  record_release_images "$release"
fi
if grep -Fxq worker <<< "$services"; then
  docker run --rm --entrypoint sh "student-portal-api:$release" \
    -c 'test -f dist/worker.js && test -f dist/worker-health.js && test -f dist/rag-queue-processor.js'
fi
# A legacy release would ignore REDIS_QUEUE_DB. Never silently reconnect it
# to an empty database, or leave a split quiz consumer behind during rollback.
prepare_topology() {
  local target=$1 current=$2
  if ! grep -q '^  quiz-worker:' "$(manifest "$target")"; then
    if grep -Eq '^REDIS_QUEUE_DB=' .env.prod && ! grep -Eq '^REDIS_QUEUE_DB=0$' .env.prod; then
      echo 'Reverse the Redis queue migration offline before restoring a legacy release.' >&2
      return 1
    fi
    if [[ -n "$current" ]] && grep -q '^  quiz-worker:' "$(manifest "$current")"; then
      RELEASE_TAG="$current" "${compose[@]}" -f "$(manifest "$current")" stop quiz-worker || return 1
    fi
  fi
}
prepare_topology "$release" "$previous"
if ! "${dc[@]}" up -d --no-build --wait --wait-timeout 240; then
  echo 'Release failed its health checks.' >&2
  # Capture state before rollback replaces the failed containers. Do not dump
  # container configuration: it contains production environment secrets.
  "${dc[@]}" ps --all >&2 || true
  for service in "${deployed_services[@]}"; do
    container=$("${dc[@]}" ps --all --quiet "$service") || container=''
    if [[ -n "$container" ]]; then
      echo "Failed release diagnostics: $service" >&2
      docker inspect --format '{{json .State}}' "$container" >&2 || true
    fi
  done
  "${dc[@]}" logs --no-color --tail 100 "${deployed_services[@]}" >&2 || true
  if [[ -n "$previous" && "$previous" != "$release" ]]; then
    echo "Restoring previous application images: $previous" >&2
    verify_release_images "$previous"
    prepare_topology "$previous" "$release"
    RELEASE_TAG="$previous" "${compose[@]}" -f "$(manifest "$previous")" up -d --no-build --wait --wait-timeout 240 || {
      echo 'Rollback failed; inspect container state and logs on the server.' >&2; exit 1;
    }
  fi
  exit 1
fi
if [[ -n "$previous" && "$previous" != "$release" ]]; then
  printf '%s\n' "$previous" > .deploy/previous-release
fi
printf '%s\n' "$release" > .deploy/current-release
echo "Release $release is healthy. Previous images retained."
