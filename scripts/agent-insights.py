#!/usr/bin/env python3
"""agent-insights: 从 pi 会话记录 + Magic Context 数据库提炼「我的 agent 使用画像」。

只做本地只读统计，不联网、不改配置。输出：
  ~/.pi/agent/insights/latest.md   人读报告
  ~/.pi/agent/insights/latest.json 机器可读快照（供后续 diff）
  ~/.pi/agent/insights/history/YYYY-MM-DD.json 每日快照

用法：
  agent-insights.py [--days N]   写 latest.md / latest.json / history/YYYY-MM-DD.json
  agent-insights.py --diff       与 history/ 里除当天外最新的快照比较，只写
                                 latest-diff.json / latest-diff.md 并打印摘要
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import glob
import json
import os
import re
import sqlite3
import sys

AGENT_DIR = os.path.expanduser("~/.pi/agent")
SESS_DIR = os.path.join(AGENT_DIR, "sessions")
OUT_DIR = os.path.join(AGENT_DIR, "insights")
CTX_DB = os.path.join(AGENT_DIR, "magic-context-storage", "context.db")
# pi-approval 已停用并归档（2026-12-02，改用 @gotgenes/pi-permission-system）。旧的审计
# 日志保留在归档目录里，只读聚合仍指向它；新会话不再产生 decisions.jsonl。
APPROVAL_LOG = os.path.join(AGENT_DIR, "archive", "disabled-extensions", "pi-approval",
                            "audit", "decisions.jsonl")
JUDGE_DURATION = re.compile(r"\bjudge:[^:\s]+:(\d+)ms\b")

DAILY_FIELDS = ("sessions", "tokens_in", "tokens_out", "total_tokens",
                "tool_calls", "tool_errors", "compactions")
STALE_DAYS = 14        # 超过这么多天没再出现的失败样本标「已消失」
RATE_DELTA_PP = 3.0    # 失败率上升判定阈值（百分点）
RATE_MIN_CALLS = 3     # 判定所需最少样本量

CMD_SPLIT = re.compile(r"\s*(?:&&|\|\||[;|])\s*")
PREFIXES = {
    "sudo", "pkexec", "env", "time", "command", "nohup", "nice", "exec",
    "timeout", "systemd-run", "watch",
}


def parse_ts(value):
    if isinstance(value, (int, float)):
        return dt.datetime.fromtimestamp(value / 1000, dt.timezone.utc)
    if isinstance(value, str):
        try:
            return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    return None


def first_command_word(segment: str) -> str:
    seg = segment.strip()
    if not seg:
        return ""
    # 去掉 env 赋值前缀与常见包装命令
    while True:
        words = seg.split(None, 1)
        if not words:
            return ""
        head = words[0]
        if "=" in head and not head.startswith(("-", "./", "/")):
            seg = words[1] if len(words) > 1 else ""
            continue
        if head in PREFIXES and len(words) > 1:
            seg = words[1]
            continue
        return os.path.basename(head) or head


def bash_families(command: str):
    out = []
    for seg in CMD_SPLIT.split(command or ""):
        word = first_command_word(seg)
        if word:
            out.append(word)
    return out


def normalize_command(command: str) -> str:
    """粗归一化：折叠空白、去掉可变参数尾部的引号内容，便于找重复命令。"""
    text = re.sub(r"\s+", " ", (command or "").strip())
    text = re.sub(r"'[^']{24,}'", "'…'", text)
    text = re.sub(r'"[^"]{24,}"', '"…"', text)
    return text[:200]


def scan_sessions(since: dt.datetime):
    sessions = []
    for path in sorted(glob.glob(os.path.join(SESS_DIR, "*", "*.jsonl"))):
        sessions.append(scan_one(path, since))
    return [s for s in sessions if s]


def scan_one(path: str, since: dt.datetime):
    sid = None
    cwd = None
    start = end = None
    models = collections.Counter()
    thinking = collections.Counter()
    tools = collections.Counter()
    tool_errors = collections.Counter()
    stops = collections.Counter()
    tokens = collections.Counter()
    request_models = collections.Counter()
    compactions = 0
    context_edits = 0
    user_msgs: list[str] = []
    n_assistant = 0
    bash_cmds: list[str] = []
    subagent_models = collections.Counter()
    error_samples = {}  # (tool, msg) -> {"count": n, "last_seen": iso}
    daily = collections.defaultdict(collections.Counter)

    try:
        fh = open(path, "r", encoding="utf-8", errors="replace")
    except OSError:
        return None

    with fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            kind = obj.get("type")
            ts = parse_ts(obj.get("timestamp"))
            day = ts.date().isoformat() if ts else None
            if ts and (start is None or ts < start):
                start = ts
            if ts and (end is None or ts > end):
                end = ts

            if kind == "session":
                sid = obj.get("id")
                cwd = obj.get("cwd")
            elif kind == "model_change":
                models[f"{obj.get('provider')}/{obj.get('modelId')}"] += 1
            elif kind == "thinking_level_change":
                thinking[obj.get("thinkingLevel")] += 1
            elif kind == "compaction":
                compactions += 1
                if day:
                    daily[day]["compactions"] += 1
            elif kind == "context_edit":
                context_edits += 1
            elif kind == "message":
                msg = obj.get("message") or {}
                role = msg.get("role")
                if role == "user":
                    for part in msg.get("content") or []:
                        if isinstance(part, dict) and part.get("type") == "text":
                            text = (part.get("text") or "").strip()
                            if text and not text.startswith("<"):
                                user_msgs.append(text[:400])
                elif role == "assistant":
                    n_assistant += 1
                    usage = msg.get("usage") or {}
                    tokens["input"] += usage.get("input", 0) or 0
                    tokens["output"] += usage.get("output", 0) or 0
                    tokens["cacheRead"] += usage.get("cacheRead", 0) or 0
                    tokens["cacheWrite"] += usage.get("cacheWrite", 0) or 0
                    if msg.get("provider") and msg.get("model"):
                        request_models[f"{msg['provider']}/{msg['model']}"] += 1
                    tokens["total"] += usage.get("totalTokens", 0) or 0
                    cost = (usage.get("cost") or {}).get("total", 0) or 0
                    tokens["cost_micro"] += int(round(cost * 1_000_000))
                    stops[msg.get("stopReason") or "?"] += 1
                    if day:
                        d = daily[day]
                        d["tokens_in"] += usage.get("input", 0) or 0
                        d["tokens_out"] += usage.get("output", 0) or 0
                        d["total_tokens"] += usage.get("totalTokens", 0) or 0
                    for part in msg.get("content") or []:
                        if not isinstance(part, dict):
                            continue
                        if part.get("type") == "toolCall":
                            name = part.get("name") or "?"
                            tools[name] += 1
                            if day:
                                daily[day]["tool_calls"] += 1
                            args = part.get("arguments") or {}
                            if name == "bash":
                                cmd = args.get("command") or ""
                                if cmd:
                                    bash_cmds.append(cmd)
                            elif name == "subagent":
                                subagent_models[args.get("model") or "(default)"] += 1
                elif role == "toolResult":
                    name = msg.get("toolName") or "?"
                    for nested in (msg.get("nestedCalls") or {}).get("calls", []):
                        inner = nested.get("name") or "?"
                        tools[inner] += 1
                        if day:
                            daily[day]["tool_calls"] += 1
                        if nested.get("status") == "error":
                            tool_errors[inner] += 1
                            if day:
                                daily[day]["tool_errors"] += 1
                    if msg.get("isError"):
                        tool_errors[name] += 1
                        if day:
                            daily[day]["tool_errors"] += 1
                        text = ""
                        for part in msg.get("content") or []:
                            if isinstance(part, dict) and part.get("type") == "text":
                                text = (part.get("text") or "").strip()
                                break
                        key = (name, re.sub(r"\s+", " ", text)[:110])
                        rec = error_samples.setdefault(key, {"count": 0, "last_seen": None})
                        rec["count"] += 1
                        if ts and (not rec["last_seen"] or ts > parse_ts(rec["last_seen"])):
                            rec["last_seen"] = ts.replace(microsecond=0).isoformat()

    if start is None:
        return None
    if start < since:
        return None
    daily[start.date().isoformat()]["sessions"] += 1

    return {
        "file": os.path.basename(path),
        "id": sid,
        "cwd": cwd,
        "start": start.isoformat(),
        "end": end.isoformat() if end else start.isoformat(),
        "minutes": round(((end - start).total_seconds() / 60.0), 1) if end else 0,
        "assistant_msgs": n_assistant,
        "user_msgs": user_msgs,
        "models": dict(models),
        "thinking": dict(thinking),
        "tools": dict(tools),
        "tool_errors": dict(tool_errors),
        "stops": dict(stops),
        "tokens": {k: v for k, v in tokens.items() if v},
        "compactions": compactions,
        "context_edits": context_edits,
        "bash_cmds": bash_cmds,
        "subagent_models": dict(subagent_models),
        "request_models": dict(request_models),
        "error_samples": error_samples,
        "daily": {k: dict(v) for k, v in daily.items()},
    }


def summarize(sessions):
    days = collections.Counter()
    projects = collections.Counter()
    models = collections.Counter()
    thinking = collections.Counter()
    tools = collections.Counter()
    tool_errors = collections.Counter()
    stops = collections.Counter()
    tokens = collections.Counter()
    cmd_family = collections.Counter()
    cmd_exact = collections.Counter()
    cmd_fail = collections.Counter()
    subagents = collections.Counter()
    request_models = collections.Counter()
    error_samples = {}  # (tool, msg) -> {"count", "last_seen"}
    daily = collections.defaultdict(collections.Counter)
    hours = collections.Counter()
    user_prompts = []
    heavy_sessions = []

    for s in sessions:
        day = s["start"][:10]
        days[day] += 1
        projects[os.path.basename(s["cwd"] or "?")] += 1
        start = dt.datetime.fromisoformat(s["start"])
        hours[start.astimezone().hour] += 1
        for k, v in s["models"].items():
            models[k] += v
        request_models.update(s["request_models"])
        for k, v in s["thinking"].items():
            thinking[k] += v
        for k, v in s["tools"].items():
            tools[k] += v
        for k, v in s["tool_errors"].items():
            tool_errors[k] += v
        for k, v in s["stops"].items():
            stops[k] += v
        for k, v in s["tokens"].items():
            tokens[k] += v
        for k, v in s["subagent_models"].items():
            subagents[k] += v
        for (name, msg), info in s.get("error_samples", {}).items():
            rec = error_samples.setdefault((name, msg), {"count": 0, "last_seen": None})
            rec["count"] += info.get("count", 0)
            last = info.get("last_seen")
            if last and (rec["last_seen"] is None or parse_ts(last) > parse_ts(rec["last_seen"])):
                rec["last_seen"] = last
        for day, vals in s.get("daily", {}).items():
            for key, val in vals.items():
                daily[day][key] += val
        for cmd in s["bash_cmds"]:
            for fam in bash_families(cmd):
                cmd_family[fam] += 1
            cmd_exact[normalize_command(cmd)] += 1
        if s["compactions"] or sum(s["tools"].values()) > 150:
            heavy_sessions.append(
                {
                    "start": s["start"],
                    "cwd": s["cwd"],
                    "tools": sum(s["tools"].values()),
                    "compactions": s["compactions"],
                    "tokens": s["tokens"].get("total", 0),
                }
            )
        user_prompts.extend(s["user_msgs"])

    return {
        "sessions": len(sessions),
        "days": days, "projects": projects, "models": models,
        "thinking": thinking, "tools": tools, "tool_errors": tool_errors,
        "stops": stops, "tokens": tokens, "cmd_family": cmd_family,
        "request_models": request_models,
        "cmd_exact": cmd_exact, "subagent_models": subagents, "hours": hours,
        "user_prompts": user_prompts, "heavy_sessions": heavy_sessions,
        "error_samples": error_samples, "daily": daily,
    }


def md_table(headers, rows):
    """md 表格头 + 行；无数据时返回「无」。"""
    if not rows:
        return ["无", ""]
    return ["| " + " | ".join(headers) + " |", "|" + "---|" * len(headers)] + list(rows) + [""]


def error_sample_map(report):
    """兼容新旧快照：返回 (tool, msg) -> {count, last_seen}。"""
    detail = report.get("error_samples_detail") or []
    if detail:
        return {(r["tool"], r["message"]): {"count": r.get("count", 0),
                                              "last_seen": r.get("last_seen")} for r in detail}
    out = {}
    for rec in report.get("error_samples_top") or []:
        try:
            (tool, msg), count = rec
        except (TypeError, ValueError):
            continue
        out[(tool, msg)] = {"count": count, "last_seen": None}
    return out


def error_detail_rows(error_samples):
    now = dt.datetime.now(dt.timezone.utc)
    rows = [{"tool": t, "message": m, "count": i["count"], "last_seen": i.get("last_seen"),
             "still_occurring": bool(i.get("last_seen")
                                     and (now - parse_ts(i["last_seen"])).days < STALE_DAYS)}
            for (t, m), i in error_samples.items()]
    rows.sort(key=lambda r: -r["count"])
    return rows


def load_previous_snapshot(history_dir, exclude=None):
    """history/ 里除 exclude（通常是当天快照）外最新的快照 → (name, data)。"""
    names = [n for n in sorted(os.listdir(history_dir)) if n.endswith(".json") and n != exclude]
    for name in reversed(names):
        try:
            with open(os.path.join(history_dir, name), encoding="utf-8") as fh:
                return name, json.load(fh)
        except (OSError, json.JSONDecodeError) as exc:
            print(f"warning: 跳过不可读快照 {name}: {exc}", file=sys.stderr)
    return None, None


def compute_diff(current, previous):
    """对比两份快照，只保留增量信号。"""
    cur_err, prev_err = error_sample_map(current), error_sample_map(previous)

    def pick(err, other, count_key):
        rows = [{"tool": t, "message": m, count_key: i["count"], "last_seen": i["last_seen"]}
                for (t, m), i in err.items() if (t, m) not in other]
        rows.sort(key=lambda r: -r[count_key])
        return rows[:40]

    def fresh(field, key, floor):
        old_vals = previous.get(field) or {}
        rows = [{key: k, "count": v} for k, v in (current.get(field) or {}).items()
                if v >= floor and old_vals.get(k, 0) < 3]
        rows.sort(key=lambda r: -r["count"])
        return rows[:20]

    cur_t, prev_t = current.get("tools") or {}, previous.get("tools") or {}
    cur_e, prev_e = current.get("tool_errors") or {}, previous.get("tool_errors") or {}
    worse = []
    for tool, calls in cur_t.items():
        old = prev_t.get(tool, 0)
        if min(calls, old) < RATE_MIN_CALLS:
            continue
        new_rate = cur_e.get(tool, 0) * 100.0 / calls
        old_rate = prev_e.get(tool, 0) * 100.0 / old
        if new_rate - old_rate >= RATE_DELTA_PP:
            worse.append({"tool": tool, "old_rate": round(old_rate, 1),
                          "new_rate": round(new_rate, 1),
                          "delta": round(new_rate - old_rate, 1),
                          "old_calls": old, "new_calls": calls})
    worse.sort(key=lambda r: -r["delta"])

    def trend(cur, prev):
        return {"previous": prev, "current": cur,
                "change_pct": round((cur - prev) * 100.0 / prev, 1) if prev else None}

    cur_tok, prev_tok = current.get("tokens") or {}, previous.get("tokens") or {}
    return {"comparison_base": None,  # 由 main 写入
            "previous_generated_at": previous.get("generated_at"),
            "new_failures": pick(cur_err, prev_err, "count"),
            "disappeared_failures": pick(prev_err, cur_err, "last_count"),
            "worse_tools": worse[:20],
            "new_repeated_cmds": fresh("cmd_exact", "cmd", 5),
            "new_cmd_families": fresh("cmd_family", "family", 10),
            "trend": {"sessions": trend(current.get("sessions", 0),
                                        previous.get("sessions", 0)),
                      "tokens_total": trend(cur_tok.get("total", 0), prev_tok.get("total", 0)),
                      "total_failures": trend(sum(cur_e.values()), sum(prev_e.values()))}}


def render_diff(diff):
    tr = diff["trend"]
    trend_rows = []
    for label, key in (("会话数", "sessions"), ("总 token", "tokens_total"),
                       ("工具失败数", "total_failures")):
        item = tr[key]
        pct = item["change_pct"]
        trend_rows.append(f"| {label} | {fmt(item['previous'])} | {fmt(item['current'])} "
                          f"| {'新增（上次为 0）' if pct is None else format(pct, '+.1f') + '%'} |")
    fails = [f"| `{r['tool']}` | {r['count']} | {(r['last_seen'] or '未知')[:16]} "
             f"| {r['message'].replace('|', '¦')[:80]} |" for r in diff["new_failures"][:15]]
    gone = [f"| `{r['tool']}` | {r['last_count']} | {(r['last_seen'] or '未知')[:16]} "
            f"| {r['message'].replace('|', '¦')[:80]} |" for r in diff["disappeared_failures"][:15]]
    worse = [f"| `{r['tool']}` | {r['old_rate']}% | {r['new_rate']}% | {r['delta']:+.1f}pp "
             f"| {r['old_calls']}→{r['new_calls']} |" for r in diff["worse_tools"]]
    fams = [f"- `{r['family']}`：{r['count']}" for r in diff["new_cmd_families"]]
    cmds = [f"- ×{r['count']} `{r['cmd'][:140]}`" for r in diff["new_repeated_cmds"]]
    blocks = [
        ("规模趋势", ["指标", "上次", "本次", "变化"], trend_rows),
        (f"新增失败样本（{len(diff['new_failures'])}）", ["工具", "次数", "最近出现", "报错摘要"], fails),
        (f"消失的失败样本（{len(diff['disappeared_failures'])}，可能已修复或窗口滚动）",
         ["工具", "上次次数", "最近出现", "报错摘要"], gone),
        (f"失败率上升（{len(diff['worse_tools'])}）", ["工具", "旧", "新", "变化", "调用数"], worse),
        (f"新增高频命令族（{len(diff['new_cmd_families'])}）", None, fams),
        (f"新增重复命令（{len(diff['new_repeated_cmds'])}）", None, cmds),
    ]
    L = [f"# insights 增量（对比 {diff['comparison_base']}）", ""]
    for title, headers, rows in blocks:
        L += [f"## {title}", ""] + (md_table(headers, rows) if headers else (rows or ["无"]) + [""])
    return "\n".join(L)


def recurring_prompts(prompts, min_len=6):
    """近似聚类：取前 8 个字符做 key，命中 >=3 次的列出样例。"""
    buckets = collections.defaultdict(list)
    for text in prompts:
        key = re.sub(r"\s+", "", text)[:8]
        if len(key) >= min_len:
            buckets[key].append(text)
    rows = [(k, v) for k, v in buckets.items() if len(v) >= 3]
    rows.sort(key=lambda kv: -len(kv[1]))
    return rows[:15]


def db_stats():
    out = {}
    if not os.path.exists(CTX_DB):
        return out
    try:
        con = sqlite3.connect(f"file:{CTX_DB}?mode=ro", uri=True)
    except sqlite3.Error:
        return out
    queries = {
        "subagent_runs": "select count(*) from subagent_invocations",
        "subagent_by_status": "select status, count(*) from subagent_invocations group by 1",
        "subagent_by_model": "select model_id, count(*) from subagent_invocations "
                             "group by 1 order by 2 desc limit 10",
        "memories": "select count(*) from memories",
        "notes_active": "select count(*) from notes where status='active'",
        "primer_count": "select count(*) from primers",
        "compartments": "select count(*) from compartments",
    }
    for key, sql in queries.items():
        try:
            out[key] = con.execute(sql).fetchall()
        except sqlite3.Error as exc:
            out[key] = f"ERR {exc}"
    con.close()
    return out


def approval_latency(since):
    """Aggregate timings from the retained approval log."""
    samples = []
    try:
        with open(APPROVAL_LOG, encoding="utf-8") as audit_log:
            for line in audit_log:
                try:
                    row = json.loads(line)
                    stamp = parse_ts(row.get("timestamp"))
                except (ValueError, TypeError):
                    continue
                if stamp is None or stamp < since:
                    continue
                match = JUDGE_DURATION.search(row.get("reason") or "")
                if match:
                    samples.append(int(match[1]))
    except OSError:
        pass
    if not samples:
        return {"samples": 0}
    samples.sort()
    return {"samples": len(samples), "p50_ms": samples[(len(samples) * 50 - 1) // 100],
            "p95_ms": samples[(len(samples) * 95 - 1) // 100]}


def fmt(n):
    return f"{n:,}"


def render(report, cfg_ctx):
    L = []
    add = L.append
    add("# agent 使用画像")
    add("")
    add(f"统计窗口：最近 {report['window_days']} 天 · 会话 {report['sessions']} 个 · "
        f"生成于 {dt.datetime.now().astimezone().strftime('%Y-%m-%d %H:%M')}")
    add("")
    tok = report["tokens"]
    add("## 1. 规模")
    add("")
    add(f"- 输入 token {fmt(tok.get('input', 0))}，输出 {fmt(tok.get('output', 0))}，"
        f"缓存读 {fmt(tok.get('cacheRead', 0))}，合计 {fmt(tok.get('total', 0))}")
    cached = tok.get("cacheRead", 0)
    prompt_tokens = tok.get("input", 0) + cached + tok.get("cacheWrite", 0)
    if prompt_tokens:
        add(f"- 缓存读取占输入比例 {cached / prompt_tokens:.1%}")
    add(f"- 会话记录的模型费用估算 ${tok.get('cost_micro', 0) / 1_000_000:,.2f}")
    add(f"- 上下文压缩 {report['compactions']} 次，上下文编辑 {report['context_edits']} 次")
    add("")
    add("## 2. 模型与思考档")
    add("")
    for k, v in collections.Counter(report["models"]).most_common(12):
        add(f"- `{k}`：{v} 次")
    add("")
    if report.get("request_models"):
        add("Pi 响应中的模型路由（含网关别名）")
        for model, count in collections.Counter(report["request_models"]).most_common(10):
            add(f"- {model} ({count} 次响应)")
        add("")
    add("思考档：" + "，".join(f"{k}={v}" for k, v in
                            collections.Counter(report["thinking"]).most_common()))
    add("")
    add("子代理模型：" + ("，".join(f"{k}={v}" for k, v in
                              collections.Counter(report["subagent_models"]).most_common()) or "无"))
    add("")
    add("## 3. 工具画像")
    add("")
    add("包含会话中保留的内层工具调用。")
    latency = report.get("approval_latency", {})
    if latency.get("samples"):
        add(f"审核日志保留的 {latency['samples']} 条模型耗时记录，"
            f"P50 {latency['p50_ms']} ms，P95 {latency['p95_ms']} ms。")
    add("")
    add("| 工具 | 调用 | 失败 | 失败率 |")
    add("|---|---|---|---|")
    for name, count in collections.Counter(report["tools"]).most_common(20):
        err = report["tool_errors"].get(name, 0)
        rate = f"{err / count * 100:.1f}%" if count else "-"
        add(f"| `{name}` | {count} | {err} | {rate} |")
    add("")
    add("停止原因：" + "，".join(f"{k}={v}" for k, v in
                            collections.Counter(report["stops"]).most_common()))
    add("")
    add("### 失败原因 Top 15（带最近出现时间）")
    add("")
    rows = []
    for rec in (report.get("error_samples_detail") or [])[:15]:
        status = ("最近仍在发生" if rec.get("still_occurring") else
                  f"已消失（>{STALE_DAYS} 天未出现）" if rec.get("last_seen") else "时间未知")
        rows.append(f"| `{rec['tool']}` | {rec['count']} | {(rec.get('last_seen') or '?')[:16]} "
                    f"| {status} | {rec['message'].replace('|', '¦')[:100]} |")
    L.extend(md_table(["工具", "次数", "最近出现", "状态", "报错摘要"], rows))
    add("### 按日趋势（最近 14 天）")
    add("")
    days = sorted((report.get("daily_stats") or {}).items())[-14:]
    L.extend(md_table(
        ["日期", "会话", "token入", "token出", "合计", "工具调用", "失败", "压缩"],
        [f"| {d} | {v['sessions']} | {fmt(v['tokens_in'])} | {fmt(v['tokens_out'])} "
         f"| {fmt(v['total_tokens'])} | {v['tool_calls']} | {v['tool_errors']} "
         f"| {v['compactions']} |" for d, v in days]))
    add("## 4. bash 命令族 Top 25")
    add("")
    for k, v in collections.Counter(report["cmd_family"]).most_common(25):
        add(f"- `{k}`：{v}")
    add("")
    add("## 5. 重复执行的相同命令 Top 15（技能/脚本候选）")
    add("")
    for k, v in collections.Counter(report["cmd_exact"]).most_common(15):
        if v < 3:
            break
        add(f"- ×{v} `{k[:150]}`")
    add("")
    add("## 6. 项目与会话分布")
    add("")
    for k, v in collections.Counter(report["projects"]).most_common(15):
        add(f"- `{k}`：{v} 次会话")
    add("")
    add("活跃时段（本地时间，按会话开始）：" + "，".join(
        f"{h:02d}点={c}" for h, c in sorted(collections.Counter(report["hours"]).items())))
    add("")
    add("## 7. 重会话（压缩或工具调用 >150）")
    add("")
    for s in sorted(report["heavy_sessions"], key=lambda x: -x["tools"])[:10]:
        add(f"- {s['start'][:16]} `{os.path.basename(s['cwd'] or '?')}` "
            f"工具 {s['tools']}，压缩 {s['compactions']}，token {fmt(s['tokens'])}")
    add("")
    add("## 8. 重复出现的用户意图（前 8 字符聚类，≥3 次）")
    add("")
    for row in report["prompt_clusters"]:
        add(f"- ×{row['count']} 「{row['sample'][:90]}」")
    add("")
    add("## 9. Magic Context 库状态")
    add("")
    for k, v in report["db"].items():
        add(f"- {k}: {v}")
    add("")
    add("## 10. 配置上下文")
    add("")
    for line in cfg_ctx:
        add(f"- {line}")
    add("")
    return "\n".join(L)


def config_context():
    lines = []
    settings_path = os.path.join(AGENT_DIR, "settings.json")
    try:
        settings = json.load(open(settings_path))
    except (OSError, json.JSONDecodeError):
        settings = {}
    if settings:
        lines.append(f"默认模型 {settings.get('defaultProvider')}/{settings.get('defaultModel')}，"
                     f"思考档 {settings.get('defaultThinkingLevel')}")
        lines.append(f"enabledModels {len(settings.get('enabledModels') or [])} 条，"
                     f"扩展 {len(settings.get('extensions') or [])} 个，"
                     f"包 {len(settings.get('packages') or [])} 个")
    agent_md = os.path.join(AGENT_DIR, "AGENTS.md")
    if os.path.exists(agent_md):
        text = open(agent_md, encoding="utf-8").read()
        lines.append(f"AGENTS.md {len(text)} 字符 / {len(text.splitlines())} 行")
    skills_dir = os.path.join(AGENT_DIR, "skills")
    if os.path.isdir(skills_dir):
        lines.append("技能：" + "、".join(sorted(os.listdir(skills_dir))))
    return lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=30)
    ap.add_argument("--diff", action="store_true",
                    help="与 history/ 里除当天外最新的快照比较，只写 latest-diff.*")
    args = ap.parse_args()

    since = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=args.days)
    sessions = scan_sessions(since)
    agg = summarize(sessions)
    report = {
        "window_days": args.days,
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "sessions": agg["sessions"],
        "tokens": dict(agg["tokens"]),
        "models": dict(agg["models"]),
        "thinking": dict(agg["thinking"]),
        "request_models": dict(agg["request_models"]),
        "approval_latency": approval_latency(since),
        "tools": dict(agg["tools"]),
        "tool_errors": dict(agg["tool_errors"]),
        "stops": dict(agg["stops"]),
        "cmd_family": dict(agg["cmd_family"]),
        "cmd_exact": dict(agg["cmd_exact"].most_common(200)),
        "subagent_models": dict(agg["subagent_models"]),
        "projects": dict(agg["projects"]),
        "hours": dict(agg["hours"]),
        "heavy_sessions": agg["heavy_sessions"],
        "compactions": sum(s["compactions"] for s in sessions),
        "context_edits": sum(s["context_edits"] for s in sessions),
        "db": db_stats(),
        "error_samples_detail": error_detail_rows(agg["error_samples"]),
        "daily_stats": {day: {f: vals.get(f, 0) for f in DAILY_FIELDS}
                        for day, vals in sorted(agg["daily"].items())},
        "error_samples_top": [[list(k), v["count"]] for k, v in
                              sorted(agg["error_samples"].items(),
                                     key=lambda kv: -kv[1]["count"])[:40]],
        "prompt_clusters": [
            {"key": k, "count": len(v), "sample": v[0][:200]}
            for k, v in recurring_prompts(agg["user_prompts"])
        ],
    }

    os.makedirs(os.path.join(OUT_DIR, "history"), exist_ok=True)
    day = dt.date.today().isoformat()

    if args.diff:
        base, previous = load_previous_snapshot(os.path.join(OUT_DIR, "history"),
                                                exclude=f"{day}.json")
        if previous is None:
            print(f"没有可比较的历史快照（{os.path.join(OUT_DIR, 'history')} 里除当天快照外为空）。")
            print("先跑一次不带 --diff 的 agent-insights.py 生成快照，之后再比较。")
            return 0
        diff = compute_diff(report, previous)
        diff["comparison_base"] = base
        diff["generated_at"] = report["generated_at"]
        with open(os.path.join(OUT_DIR, "latest-diff.json"), "w", encoding="utf-8") as fh:
            json.dump(diff, fh, ensure_ascii=False, indent=1)
        text = render_diff(diff)
        with open(os.path.join(OUT_DIR, "latest-diff.md"), "w", encoding="utf-8") as fh:
            fh.write(text)
        print(text)
        print(f"\n摘要：新增失败 {len(diff['new_failures'])} 条，消失 {len(diff['disappeared_failures'])} 条，"
              f"失败率上升 {len(diff['worse_tools'])} 个工具，新增命令族 "
              f"{len(diff['new_cmd_families'])} 个 → {OUT_DIR}/latest-diff.md")
        return 0

    snapshot = os.path.join(OUT_DIR, "history", f"{day}.json")
    for path in (os.path.join(OUT_DIR, "latest.json"), snapshot):
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(report, fh, ensure_ascii=False, indent=1)
    md = render(report, config_context())
    with open(os.path.join(OUT_DIR, "latest.md"), "w", encoding="utf-8") as fh:
        fh.write(md)

    print(md)
    print(f"\n报告已写入 {OUT_DIR}/latest.md（快照 {snapshot}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
