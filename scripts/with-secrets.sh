#!/bin/sh
set -eu

unit=reminder-myself.service
default_project_id=project-9e710004-bb5d-4e33-b76

usage() {
  printf '使い方: %s {start [PROJECT_ID]|stop|status|logs}\n' "$0" >&2
  exit 2
}

read_secret() {
  secret_id=$1
  if ! value=$(CLOUDSDK_CONFIG="$sdk_config" gcloud secrets versions access latest \
      --project="$project_id" --secret="$secret_id" --quiet); then
    printf 'Secret Manager の %s を取得できませんでした。\n' "$secret_id" >&2
    return 1
  fi

  case "$value" in
    *[![:space:]]*) printf '%s' "$value" ;;
    *) printf 'Secret Manager の %s が空です。\n' "$secret_id" >&2; return 1 ;;
  esac
}

case "${1:-}" in
  start)
    project_id=${2-$default_project_id}
    [ "$#" -le 2 ] && [ -n "$project_id" ] || usage
    app_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
    for executable in node gcloud; do
      if ! command -v "$executable" >/dev/null 2>&1; then
        printf '%s が PATH にありません。\n' "$executable" >&2
        exit 1
      fi
    done

    exec sudo systemd-run --unit="$unit" --collect \
      --uid="$(id -u)" --working-directory="$app_dir" --setenv="PATH=$PATH" \
      --property=Type=exec --property=Restart=always --property=RestartSec=15s \
      -- "$app_dir/scripts/with-secrets.sh" run "$project_id"
    ;;
  run)
    [ "$#" -eq 2 ] && [ -n "$2" ] || usage
    project_id=$2
    sdk_config=$(mktemp -d)
    trap 'rm -rf -- "$sdk_config"' 0
    DISCORD_TOKEN=$(read_secret argus-discord-token)
    GEMINI_API_KEY=$(read_secret argus-prod-gemini-api-key)
    rm -rf -- "$sdk_config"
    trap - 0
    export DISCORD_TOKEN GEMINI_API_KEY
    exec node --env-file-if-exists=.env src/bot.js
    ;;
  stop)
    [ "$#" -eq 1 ] || usage
    exec sudo systemctl stop "$unit"
    ;;
  status)
    [ "$#" -eq 1 ] || usage
    exec systemctl --no-pager status "$unit"
    ;;
  logs)
    [ "$#" -eq 1 ] || usage
    exec sudo journalctl --no-pager -n 50 -u "$unit"
    ;;
  *) usage ;;
esac
