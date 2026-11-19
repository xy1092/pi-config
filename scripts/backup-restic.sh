#!/usr/bin/env bash
# restic 离盘备份：资料 + pi 状态 + 手写配置 + /etc/nixos
# --ready 供 systemd ExecCondition 使用，--status 报告介质与最近一次成功时间。
set -euo pipefail

MEDIA="${RESTIC_MEDIA:-/run/media/xy/shandisk}"
REPO="${RESTIC_REPOSITORY:-$MEDIA/restic-nixos}"
PASSWORD_FILE="${RESTIC_PASSWORD_FILE:-$HOME/.config/restic/password}"
LOG_DIR="$HOME/.local/state/restic-backup"
LOG="$LOG_DIR/last.log"
STAMP="$HOME/.local/state/restic-backup/last-success"

media_ready() { mountpoint -q "$MEDIA" && [ -f "$REPO/config" ]; }

case "${1:-}" in
  --ready)
    if media_ready; then exit 0; fi
    printf '备份盘未挂载或仓库不可用\n' >&2
    exit 1
    ;;
  --status)
    if media_ready; then printf '备份介质可用\n'; else printf '备份介质不可用\n'; fi
    if [ ! -f "$STAMP" ]; then printf '无成功备份记录\n'; exit 1; fi
    printf '最近一次成功备份 %s\n' "$(cat "$STAMP")"
    if (( $(date +%s) - $(stat -c %Y "$STAMP") > 7 * 86400 )); then
      printf '最近一次成功备份已超过 7 天\n' >&2
      exit 1
    fi
    exit 0
    ;;
  '') ;;
  *) printf '用法 %s [--ready|--status]\n' "$0" >&2; exit 2 ;;
esac

mkdir -p "$LOG_DIR"
exec > >(tee -a "$LOG") 2>&1

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }

media_ready || { log "备份盘未挂载或仓库不可用"; exit 75; }
command -v restic >/dev/null || { log "restic 不在 PATH"; exit 1; }
[ -r "$PASSWORD_FILE" ] || { log "缺少密码文件 $PASSWORD_FILE"; exit 1; }

export RESTIC_REPOSITORY="$REPO"
export RESTIC_PASSWORD_FILE="$PASSWORD_FILE"

log "开始备份 → $REPO"
restic backup \
  --tag nixos-laptop \
  --host "$(hostname)" \
  --one-file-system \
  --exclude='**/node_modules' \
  --exclude='**/.cache' \
  --exclude='**/.direnv' \
  --exclude='**/result' \
  --exclude='**/*.tmp' \
  --exclude="$HOME/tmp" \
  --exclude="$HOME/tmp-exam" \
  --exclude="$HOME/Downloads" \
  --exclude="$HOME/.pi/agent/npm" \
  --exclude="$HOME/.pi/agent/vendor" \
  --exclude="$HOME/.pi/agent/tmp" \
  --exclude="$HOME/.pi/agent/archive" \
  --exclude="$HOME/.pi/agent/web-search-cache" \
  --exclude="$HOME/.config/Code/Cache" \
  --exclude="$HOME/.config/Code/CachedData" \
  --exclude="$HOME/.config/google-chrome" \
  --exclude="$HOME/.local/share/Steam" \
  "$HOME/projects" \
  "$HOME/ppt-master" \
  "$HOME/Documents" \
  "$HOME/zhenti" \
  "$HOME/.pi/agent" \
  "$HOME/.config/niri" \
  "$HOME/.config/clavis" \
  "$HOME/.config/magpie" \
  "$HOME/.config/fish" \
  "$HOME/.config/kitty" \
  "$HOME/.config/fcitx5" \
  "$HOME/.config/herdr" \
  "$HOME/.gitconfig" \
  "$HOME/.ssh" \
  "$HOME/campus-net" \
  "$HOME/.local/state/restic-extra" \
  "$HOME/sbctl-keys-2026-10-27.tar.gz" \
  /etc/nixos

restic forget --tag nixos-laptop --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
restic check --read-data-subset=2%

date '+%F %T' > "$STAMP"
log "备份完成"
