# 普通 Pi 的日常入口

`pi` 从 PATH 进入 `~/.local/bin/pi`，转交系统自带的 Pi。启动器复用 `agent-lab.slice`，整个 slice 共享 4 GiB 回收阈值、6 GiB 内存上限、1 GiB swap 和 256 个 tasks。子进程自动继承所在 slice 的限额。用户级 systemd 或 slice 不可用时，启动器向 stderr 提示，然后直接运行 Pi。

Magic Context 负责日常记忆和上下文压缩。普通 Pi 使用现有配置和会话目录。`pi-work` 的独立配置适用于隔离验证。

## 恢复环境后的检查

在 NixOS 已安装 `agent-lab.slice` 并恢复日常 Pi 配置后，执行以下命令。

```bash
~/.pi/agent/scripts/install-pi-daily.sh
command -v pi
pi --version
systemctl --user show agent-lab.slice -p LoadState -p MemoryHigh -p MemoryMax
systemctl --user list-timers 'pi-insights*'
```

安装脚本用软链连接仓库文件，遇到已有的不同文件会退出。需要临时绕过包装器时可直接执行 `/run/current-system/sw/bin/pi`。删除安装脚本创建的 `~/.local/bin/pi` 软链后，新进程走原启动路径。

用 `~/.pi/agent/scripts/backup-restic.sh --status` 查看介质及上一次成功时间。挂载介质后，`systemctl --user start restic-backup.service` 运行备份，`journalctl --user -u restic-backup.service` 查看结果。恢复演练应从实际 Restic 快照提取配置和会话到独立目录，再核对版本与普通 Pi 的启动行为。
