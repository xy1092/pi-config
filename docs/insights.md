# Agent 自优化闭环使用说明

闭环由三部分组成：每天零 token 的本地统计、每周联网的外部信号采集、以及由人触发的 `/weekly-review` 提案流程。数据全在本地，提案由人决定是否落地。

```
每日 04:10  insights ← scripts/agent-insights.py
                       └→ insights/latest.md · latest.json · history/YYYY-MM-DD.json
每周一 04:20 signals ← scripts/collect-signals.py（pi/HN/Reddit/arXiv/X）
                       └→ insights/signals/YYYY-Www.json · .md
人工       /weekly-review（pi 会话内）
                       ├→ 低风险改动（确认后 commit 可回滚） · 中高风险提案（选项 + 风险 + 推荐）
                       └→ 外部信号去留判断（值得跟进 / 明确不跟进 / 待观察）
```

| 文件 | 作用 |
| --- | --- |
| `scripts/agent-insights.py` | 只读扫描 `sessions/*/*.jsonl` 与 Magic Context 库，生成使用画像；`--diff` 输出与上一份快照的差异 |
| `scripts/collect-signals.py` | 联网采集外部信号，每个源独立 fail-soft，输出周报 |
| `scripts/systemd/pi-insights.{service,timer}` | 每日跑 agent-insights.py，日志 `~/.local/state/pi-insights/daily.log` |
| `scripts/systemd/pi-insights-weekly.{service,timer}` | 每周跑 collect-signals.py，日志同目录 `weekly.log` |
| `prompts/weekly-review.md` | `/weekly-review` 提示模板（用户级模板目录，文件名即命令名） |
| `docs/insights-policy.md` | 白名单/黑名单、commit 规范、回滚、每周期上限 |

`insights/` 已进 `.gitignore`：内含原始会话统计，可能带私人内容，不要提交或上传。

## 安装

单元文件在仓库里，由用户级 systemd 引用。以下命令需手动执行（本仓库不自动 enable 任何东西）。

### 1. 建日志目录

```bash
mkdir -p ~/.local/state/pi-insights
```

`pi-insights.service` 里也有 `ExecStartPre=mkdir -p` 兜底，但先建好能让首次手动测试写进同一文件。

### 2. 安装 systemd user 单元

`cp` 是拷贝，改了仓库里的单元必须重新 `cp` 再 `daemon-reload`；若希望仓库是唯一真源则改用下面的软链。

```bash
cd ~/.pi/agent && mkdir -p ~/.config/systemd/user
cp scripts/systemd/pi-insights.service scripts/systemd/pi-insights.timer \
   scripts/systemd/pi-insights-weekly.service scripts/systemd/pi-insights-weekly.timer \
   ~/.config/systemd/user/
systemctl --user daemon-reload
```

软链版本：

```bash
ln -sf ~/.pi/agent/scripts/systemd/pi-insights.service ~/.config/systemd/user/
ln -sf ~/.pi/agent/scripts/systemd/pi-insights.timer ~/.config/systemd/user/
ln -sf ~/.pi/agent/scripts/systemd/pi-insights-weekly.service ~/.config/systemd/user/
ln -sf ~/.pi/agent/scripts/systemd/pi-insights-weekly.timer ~/.config/systemd/user/
systemctl --user daemon-reload
```

### 3. 启动定时器

```bash
systemctl --user enable --now pi-insights.timer
systemctl --user enable --now pi-insights-weekly.timer
```

两个 timer 均为 `Persistent=true`：关机错过触发点后，下次开机补跑一次。

### 4. 加载提示模板

在 pi 会话里执行 `/reload`，之后 `/weekly-review` 出现在补全中（可带可选参数，如 `/weekly-review 失败率`）。模板改动同样需要 `/reload`。

### 5. 验证

```bash
systemd-analyze --user verify ~/.pi/agent/scripts/systemd/pi-insights{,-weekly}.{service,timer}
systemctl --user list-timers 'pi-insights*'
systemctl --user start pi-insights.service && systemctl --user status pi-insights.service
tail -n 20 ~/.local/state/pi-insights/daily.log
```

## 手动运行

三个脚本都能脱离 systemd 直接跑。注意 systemd user 单元的 PATH 里没有 `/etc/profiles/per-user/xy/bin`，所以单元里写的是 python3 绝对路径。

```bash
cd ~/.pi/agent

# 内部统计（只读本地，约 1 秒）
/etc/profiles/per-user/xy/bin/python3 scripts/agent-insights.py --days 30
# 与上一份 history/*.json 比较，生成 insights/latest-diff.md
/etc/profiles/per-user/xy/bin/python3 scripts/agent-insights.py --diff

# 外部信号：先 dry-run 看会请求什么，再真跑（联网，单源超时即跳过）
/etc/profiles/per-user/xy/bin/python3 scripts/collect-signals.py --dry-run
/etc/profiles/per-user/xy/bin/python3 scripts/collect-signals.py
```

日志（`StandardOutput`/`StandardError` 都 `append:` 到同一文件，`UMask=0077`）：

```bash
tail -f ~/.local/state/pi-insights/daily.log
journalctl --user -u pi-insights.service -n 50
```

## 数据保留与清理

| 路径 | 内容 | 建议保留 |
| --- | --- | --- |
| `insights/latest.md` · `latest.json` · `latest-diff.md` | 最新快照 | 覆盖写，无需清理 |
| `insights/history/YYYY-MM-DD.json` | 每日快照（约 200 KB/份） | 90 天 |
| `insights/signals/YYYY-Www.json` · `.md` | 每周外部信号 | 12 周 |
| `~/.local/state/pi-insights/*.log` | 运行日志 | 手工轮转（未配 logrotate） |

```bash
find ~/.pi/agent/insights/history -name '*.json' -mtime +90 -delete   # 快照留 90 天
# 日志用截断而不是删除，保持 append 可写
: > ~/.local/state/pi-insights/daily.log; : > ~/.local/state/pi-insights/weekly.log
```

## 卸载

```bash
systemctl --user disable --now pi-insights.timer pi-insights-weekly.timer
rm -f ~/.config/systemd/user/pi-insights.service \
      ~/.config/systemd/user/pi-insights.timer \
      ~/.config/systemd/user/pi-insights-weekly.service \
      ~/.config/systemd/user/pi-insights-weekly.timer
systemctl --user daemon-reload
systemctl --user reset-failed pi-insights.service pi-insights-weekly.service
```

删除数据（不可恢复，删前确认不需要历史对比）：

```bash
rm -rf ~/.pi/agent/insights/{latest.md,latest.json,latest-diff.md,history,signals}
rm -rf ~/.local/state/pi-insights
```

模板不删也不占资源；要移除命令就删 `prompts/weekly-review.md` 再 `/reload`。

## 故障排查

- **服务立刻失败**：`journalctl --user -u pi-insights.service -n 30`。最常见是日志目录不存在（第 1 步），或复制单元后忘了 `daemon-reload`。
- **`unit not found`**：`systemctl --user` 只认 `~/.config/systemd/user/` 下的单元，仓库原件必须复制或软链过去。
- **`No module named ...`**：脚本只用标准库，说明跑的不是 `/etc/profiles/per-user/xy/bin/python3`。
- **weekly 无输出**：`collect-signals.py` 每个源 fail-soft，失败写进 JSON 的 `error` 字段而非退出码；查 `weekly.log` 与最新 `signals/*.json`。
- **timer 不触发 / 命令不存在**：`systemctl --user list-timers 'pi-insights*'` 看 `NEXT`（`RandomizedDelaySec` 会让触发点偏移 15/30 分钟，属正常）；`/weekly-review` 需 `~/.pi/agent/prompts/weekly-review.md` 存在且已 `/reload`。

策略与护栏（低风险白名单、commit 规范、回滚、每周期上限）见 `docs/insights-policy.md`。
