#!/usr/bin/env bash
# 一次性执行：Magic Context 0.49.12 -> 0.49.87 升级 + 本地补丁重放 + 清理 pi-approval 兼容壳。
# 运行前提：所有 pi 进程已退出（脚本会检查）。失败时用最后打印的回滚命令恢复。
set -euo pipefail

AGENT="$HOME/.pi/agent"
VENDOR="$AGENT/vendor"
MC="$VENDOR/node_modules/@cortexkit/pi-magic-context"
TARGET="0.49.87"
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP="$AGENT/backups/pi-mc-pre-upgrade-$STAMP.tgz"

say() { printf '\n=== %s\n' "$*"; }
die() { printf '错误: %s\n' "$*" >&2; exit 1; }

command -v npm >/dev/null || die "npm 不在 PATH"
command -v python3 >/dev/null || die "python3 不在 PATH"

say "1/7 检查是否有 pi 在运行"
if pgrep -x pi >/dev/null 2>&1; then
  pgrep -ax pi | sed 's/^/  /'
  die "仍有 pi 进程；请退出所有 pi 会话后重跑（Magic Context 升级必须在 Pi 停止时进行）"
fi
echo "  没有运行中的 pi"

say "2/7 备份当前 Magic Context"
CURRENT=$(node -e "console.log(require('$MC/package.json').version)")
mkdir -p "$AGENT/backups"
tar -C "$VENDOR/node_modules/@cortexkit" -czf "$BACKUP" pi-magic-context
chmod 600 "$BACKUP"
echo "  当前版本 $CURRENT -> 备份 $BACKUP"
echo "  回滚: rm -rf '$MC' && tar -C '$VENDOR/node_modules/@cortexkit' -xzf '$BACKUP'"

say "3/7 安装 @cortexkit/pi-magic-context@$TARGET"
cd "$VENDOR"
ONNXRUNTIME_NODE_INSTALL=skip ONNXRUNTIME_NODE_INSTALL_CUDA=skip \
  npm install --save-exact --no-audit --no-fund "@cortexkit/pi-magic-context@$TARGET" 2>&1 | tail -5
INSTALLED=$(node -e "console.log(require('$MC/package.json').version)")
[ "$INSTALLED" = "$TARGET" ] || die "安装后版本为 $INSTALLED，与目标 $TARGET 不符"

say "4/7 重放本地补丁"
python3 "$AGENT/scripts/patch-magic-context-home.py" || die "home 项目补丁未应用（上游代码已变，先人工核对）"
python3 "$AGENT/scripts/patch-magic-context-overflow.py" || die "overflow 补丁未应用"

say "5/7 跑 Magic Context 相关单测"
cd "$AGENT"
node --test scripts/magic-context-home.test.mjs scripts/magic-context-overflow.test.mjs

say "6/7 清理 pi-approval 兼容壳"
if node -e "const s=require('$AGENT/settings.json');process.exit(JSON.stringify(s).includes('pi-approval')?0:1)"; then
  echo "  settings.json 仍引用 pi-approval，保留该目录"
else
  rm -rf "$AGENT/extensions/pi-approval"
  echo "  已删除 extensions/pi-approval（仅用于给升级前的老会话续命）"
fi

say "7/7 体检"
node scripts/pi-doctor.mjs | tail -6

say "完成"
echo "  Magic Context: $CURRENT -> $INSTALLED（含 home + overflow 两个本地补丁）"
echo "  备份: $BACKUP"
echo "  接下来: 开一个新的 pi 会话，跑一次 ctx_search 与一次压缩，确认退出时不再有 embedding 崩溃"
