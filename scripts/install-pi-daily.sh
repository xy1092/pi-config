#!/usr/bin/env bash
# Install the daily launcher and local observation timers for the current user.
set -euo pipefail

scripts_dir=$(dirname -- "$(realpath -- "${BASH_SOURCE[0]}")")
unit_dir=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
mkdir -p "$HOME/.local/bin" "$unit_dir"

link_file() {
  local source=$1 target=$2
  if [[ -L $target && $(realpath -- "$target") == "$source" ]]; then
    return
  fi
  ln -sT -- "$source" "$target"
}

link_file "$scripts_dir/pi" "$HOME/.local/bin/pi"
link_file "$scripts_dir/pi-full" "$HOME/.local/bin/pi-full"
for name in pi-insights pi-insights-weekly; do
  link_file "$scripts_dir/systemd/$name.service" "$unit_dir/$name.service"
  link_file "$scripts_dir/systemd/$name.timer" "$unit_dir/$name.timer"
done
systemctl --user daemon-reload
systemctl --user enable --now pi-insights.timer pi-insights-weekly.timer
