#!/usr/bin/env bash
# restic 离盘备份：资料 + pi 状态 + 手写配置 + /etc/nixos
# 介质不在就静默跳过；成功/失败都写日志，超过 7 天没有快照由 check 模式报出。
set -euo pipefail

MEDIA="${RESTIC_MEDIA:-/run/media/xy/shandisk}"
REPO="${RESTIC_REPOSITORY:-$MEDIA/restic-nixos}"
PASSWORD_FILE="${RESTIC_PASSWORD_FILE:-$HOME/.config/restic/password}"
LOG_DIR="$HOME/.local/state/restic-backup"
LOG="$LOG_DIR/last.log"
STAMP="$HOME/.local/state/restic-backup/last-success"

mkdir -p "$LOG_DIR"
exec > >(tee -a "$LOG") 2>&1

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }

if ! mountpoint -q "$MEDIA" && [ ! -d "$REPO" ]; then
  log "备份盘未挂载或仓库不存在（$REPO），跳过"
  exit 0
fi

command -v restic >/dev/null || { log "restic 不在 PATH（尚未 switch 安装），跳过"; exit 0; }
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
