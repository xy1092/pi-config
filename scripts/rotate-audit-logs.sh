#!/bin/bash
# Pi 审计日志轮转脚本
# 用法：将此脚本加入 cron 或定期手动执行

# pi-approval 已停用并归档到 archive/disabled-extensions/（2026-12-02）；
# 轮转只服务归档里那份历史日志，不再有新的 decisions.jsonl 产生。
APPROVAL_DIR="$HOME/.pi/agent/archive/disabled-extensions/pi-approval/audit"
SAFETY_DIR="$HOME/.pi/agent/extensions/pi-safety/shots"
ARCHIVE_DIR="$HOME/.pi/agent/archive/audit-logs"

# 创建归档目录
mkdir -p "$ARCHIVE_DIR"

# 轮转已归档的 pi-approval 审计日志（当超过 1MB 时）
if [ -f "$APPROVAL_DIR/decisions.jsonl" ]; then
  SIZE=$(stat -c%s "$APPROVAL_DIR/decisions.jsonl" 2>/dev/null || stat -f%z "$APPROVAL_DIR/decisions.jsonl" 2>/dev/null)
  if [ "$SIZE" -gt 1048576 ]; then
    TIMESTAMP=$(date +%Y%m%d-%H%M%S)
    gzip -c "$APPROVAL_DIR/decisions.jsonl" > "$ARCHIVE_DIR/decisions-$TIMESTAMP.jsonl.gz"
    echo "$(date): 归档 decisions.jsonl ($SIZE bytes) 到 $ARCHIVE_DIR/decisions-$TIMESTAMP.jsonl.gz" >> "$ARCHIVE_DIR/rotation.log"
    # 清空当前日志（保留最近 100 行）
    tail -100 "$APPROVAL_DIR/decisions.jsonl" > "$APPROVAL_DIR/decisions.jsonl.tmp"
    mv "$APPROVAL_DIR/decisions.jsonl.tmp" "$APPROVAL_DIR/decisions.jsonl"
  fi
fi

# 清理 pi-safety shots（保留最近 10 个会话）
if [ -d "$SAFETY_DIR" ]; then
  SESSION_COUNT=$(ls -1 "$SAFETY_DIR" | wc -l)
  if [ "$SESSION_COUNT" -gt 10 ]; then
    SESSIONS_TO_REMOVE=$((SESSION_COUNT - 10))
    ls -1t "$SAFETY_DIR" | tail -n "$SESSIONS_TO_REMOVE" | while read session; do
      TIMESTAMP=$(date +%Y%m%d-%H%M%S)
      tar -czf "$ARCHIVE_DIR/shots-$session-$TIMESTAMP.tar.gz" -C "$SAFETY_DIR" "$session"
      rm -rf "$SAFETY_DIR/$session"
      echo "$(date): 归档并删除会话 $session" >> "$ARCHIVE_DIR/rotation.log"
    done
  fi
fi

echo "$(date): 审计日志轮转完成" >> "$ARCHIVE_DIR/rotation.log"
