#!/usr/bin/env python3
"""collect-signals: 采集 pi/agent 工程相关的外部信号，产出周报。

源（每源独立 fail-soft，单源失败只写 error，不影响其它源，退出码恒为 0）：
  pi         GitHub releases + 最近 commits + npm registry latest，并与本机已装版本比对
  hackernews hn.algolia.com/api/v1/search_by_date（最近 N 天）
  reddit     r/LocalLLaMA, r/MachineLearning, r/ClaudeAI 的 top.json?t=week（403 时回退 .rss）
  arxiv      export.arxiv.org/api/query（cs.AI/cs.CL/cs.SE，最近 N 天）
  twitter    agent-reach twitter search（best-effort，未配置时降级为 warning）

输出：
  ~/.pi/agent/insights/signals/YYYY-Www.json  机器可读（供 review 消费）
  ~/.pi/agent/insights/signals/YYYY-Www.md    人读中文摘要

纯标准库；不写 ~/.pi/agent 之外的文件；--dry-run 只打印将请求的 URL/命令，不联网。

用法：collect-signals.py [--days N] [--dry-run] [--timeout 60]
"""
from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

AGENT_DIR = Path(os.path.expanduser("~/.pi/agent"))
OUT_DIR = AGENT_DIR / "insights" / "signals"
NPM_DIR = AGENT_DIR / "npm"

GITHUB_REPO = "earendil-works/pi"
NPM_PKG = "@earendil-works/pi-coding-agent"
UA = "pi-agent-insights/1.0 (+https://github.com/earendil-works/pi)"

REQ_TIMEOUT = 12          # 单次 HTTP 请求上限（秒）
SOURCE_BUDGET = 32        # 单个源内部总预算（秒），保证全局 60s 兜底能收口
MAX_RETRY = 2             # 每个 URL 最多尝试次数（含首次）

HN_QUERIES = [
    "coding agent",
    "LLM tool use",
    "MCP server",
    "context engineering",
    "prompt caching",
    "agent harness",
    "Claude Code",
]
REDDIT_SUBS = ["LocalLLaMA", "MachineLearning", "ClaudeAI"]
REDDIT_LIMIT = 15
ARXIV_CATS = ("cs.AI", "cs.CL", "cs.SE")
ARXIV_QUERIES = ["coding agent", "tool use", "context engineering", "prompt caching"]
ARXIV_MAX = 8
TWITTER_QUERIES = ["pi coding agent", "agent harness tool use", "context engineering"]
TWITTER_LIMIT = 5

ATOM = "{http://www.w3.org/2005/Atom}"


# ──────────────────────────── 通用工具 ────────────────────────────


class Budget:
    """单个源的内部预算：请求前先问剩余时间，超时即停，不再发新请求。"""

    def __init__(self, seconds: float):
        self.deadline = time.monotonic() + seconds

    def left(self, cap: float = REQ_TIMEOUT) -> float:
        left = self.deadline - time.monotonic()
        if left <= 0.5:
            raise TimeoutError("source budget exhausted")
        return min(cap, left)


def _headers(extra: dict | None = None) -> dict:
    h = {"User-Agent": UA, "Accept": "*/*"}
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token and (extra or {}).get("__github"):
        h["Authorization"] = f"Bearer {token}"
    h.update({k: v for k, v in (extra or {}).items() if not k.startswith("__")})
    return h


def http_get(url: str, budget: Budget, extra_headers: dict | None = None) -> bytes:
    """带 UA、超时与有限重试的 GET；失败抛最后一次异常。"""
    last: Exception | None = None
    hdrs = _headers(extra_headers)
    for attempt in range(MAX_RETRY):
        try:
            req = urllib.request.Request(url, headers=hdrs)
            with urllib.request.urlopen(req, timeout=budget.left()) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            last = exc
            if exc.code < 500:  # 4xx 重试无意义
                raise
        except Exception as exc:  # URLError / TimeoutError / socket
            last = exc
        if attempt + 1 < MAX_RETRY:
            time.sleep(0.6)
    raise last if last else RuntimeError("unknown error")


def http_json(url: str, budget: Budget, extra_headers: dict | None = None):
    return json.loads(http_get(url, budget, extra_headers).decode("utf-8", "replace"))


def iso_week(moment: dt.datetime) -> tuple[str, str]:
    year, week, _ = moment.isocalendar()
    return f"{year}-W{week:02d}", moment.strftime("%Y-%m-%d")


def shorten(text: str, limit: int = 160) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def first_line(text: str, limit: int = 110) -> str:
    for line in str(text or "").splitlines():
        line = line.strip().lstrip("-*# ").strip()
        if line:
            return shorten(line, limit)
    return ""


def release_summary(body: str, limit: int = 130) -> str:
    """release body 的首行往往是 "### New Features"，改取头两条 bullet。"""
    bullets = []
    for raw in str(body or "").splitlines():
        line = raw.strip()
        if not line.startswith(("- ", "* ")):
            continue
        line = line[2:].replace("**", "").replace("`", "").strip()
        if line:
            bullets.append(line.rstrip("。."))
        if len(bullets) == 2:
            break
    return shorten("；".join(bullets), limit) if bullets else first_line(body, limit)


def empty_source(name: str, error: str | None = None, status: str = "error", **extra) -> dict:
    data = {"source": name, "status": status, "items": []}
    if error:
        data["error"] = error
    data.update(extra)
    return data


def describe(exc: Exception) -> str:
    if isinstance(exc, urllib.error.HTTPError):
        return f"HTTP {exc.code} {exc.reason}"
    if isinstance(exc, urllib.error.URLError):
        return f"URLError: {exc.reason}"
    return f"{type(exc).__name__}: {exc}"


# ────────────────────── URL / 命令计划 ──────────────────────
# dry-run 与真实运行共用这些函数，避免两者漂移。


def plan_pi() -> list[str]:
    return [
        f"https://api.github.com/repos/{GITHUB_REPO}/releases?per_page=5",
        f"https://api.github.com/repos/{GITHUB_REPO}/commits?per_page=10",
        f"https://registry.npmjs.org/{NPM_PKG}/latest",
        "# local: pi --version ; ~/.pi/agent/npm/node_modules/@earendil-works/*/package.json",
    ]


def plan_hn(queries: list[str], since_ts: int) -> list[str]:
    return [
        "https://hn.algolia.com/api/v1/search_by_date?"
        + urllib.parse.urlencode(
            {
                "query": q,
                "tags": "story",
                "hitsPerPage": 8,
                "numericFilters": f"created_at_i>{since_ts}",
            }
        )
        for q in queries
    ]


# Reddit 在本机常因出口 IP 被封：www 的 .json 返回 403，old.reddit 返回 HTML 拦截页，
# 而 www 的 .rss（Atom）仍可用（无 score/评论数）。按顺序尝试，拿到条目即停。
REDDIT_ENDPOINTS = [
    ("https://www.reddit.com/r/{sub}/top.json?t=week&limit=" + str(REDDIT_LIMIT), "json"),
    ("https://old.reddit.com/r/{sub}/top.json?t=week&limit=" + str(REDDIT_LIMIT), "json"),
    ("https://www.reddit.com/r/{sub}/top/.rss?t=week", "atom"),
]


def plan_reddit(subs: list[str]) -> list[str]:
    return [tpl.format(sub=sub) for sub in subs for tpl, _ in REDDIT_ENDPOINTS]


def plan_arxiv(queries: list[str], cats: tuple[str, ...]) -> list[str]:
    cat_expr = " OR ".join(f"cat:{c}" for c in cats)
    return [
        "https://export.arxiv.org/api/query?"
        + urllib.parse.urlencode(
            {
                "search_query": f'({cat_expr}) AND all:"{q}"',
                "start": 0,
                "max_results": ARXIV_MAX,
                "sortBy": "submittedDate",
                "sortOrder": "descending",
            }
        )
        for q in queries
    ]


def plan_twitter(queries: list[str]) -> list[str]:
    exe = shutil.which("agent-reach") or "agent-reach（未安装）"
    return [f'{exe} twitter search "{q}" --limit {TWITTER_LIMIT}' for q in queries]


def plan_since(days: int) -> int:
    return int(time.time()) - days * 86400


# ──────────────────────── 各源采集 ────────────────────────


def local_versions() -> dict:
    """本机已装 pi 版本：优先 CLI，其次 npm 目录里的 package.json。"""
    info: dict = {"pi_cli": None, "npm_package": None, "path": None}
    exe = shutil.which("pi")
    if exe:
        info["path"] = os.path.realpath(exe)
        try:
            out = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=8)
            if out.returncode == 0:
                info["pi_cli"] = (out.stdout.strip().splitlines() or [""])[0].strip() or None
        except Exception as exc:
            info["pi_cli_error"] = describe(exc)
    pattern = str(NPM_DIR / "node_modules" / "@earendil-works" / "*" / "package.json")
    for path in glob.glob(pattern, include_hidden=True):
        try:
            with open(path, encoding="utf-8") as fh:
                pkg = json.load(fh)
        except Exception:
            continue
        if pkg.get("name") == NPM_PKG:
            info["npm_package"] = pkg.get("version")
            break
    return info


def fetch_pi(days: int) -> dict:
    budget = Budget(SOURCE_BUDGET)
    items: list[dict] = []
    errors: list[str] = []
    local: dict = {"pi_cli": None, "npm_package": None, "path": None}

    try:
        local = local_versions()
    except Exception as exc:
        errors.append(f"local version: {describe(exc)}")

    gh_headers = {"Accept": "application/vnd.github+json", "__github": True}
    latest_npm = None

    try:
        rel = http_json(
            f"https://api.github.com/repos/{GITHUB_REPO}/releases?per_page=5", budget, gh_headers
        )
        for r in rel if isinstance(rel, list) else []:
            tag = r.get("tag_name") or ""
            summary = release_summary(r.get("body") or "")
            items.append(
                {
                    "title": f"{tag} — {summary}" if summary else tag,
                    "url": r.get("html_url") or f"https://github.com/{GITHUB_REPO}/releases",
                    "meta": {
                        "kind": "release",
                        "tag": tag,
                        "published_at": r.get("published_at"),
                        "prerelease": bool(r.get("prerelease")),
                    },
                }
            )
    except Exception as exc:
        errors.append(f"releases: {describe(exc)}")

    try:
        commits = http_json(
            f"https://api.github.com/repos/{GITHUB_REPO}/commits?per_page=10", budget, gh_headers
        )
        for c in commits if isinstance(commits, list) else []:
            commit = c.get("commit") or {}
            author = commit.get("author") or {}
            items.append(
                {
                    "title": first_line(commit.get("message") or "", 100) or "(no message)",
                    "url": c.get("html_url") or f"https://github.com/{GITHUB_REPO}",
                    "meta": {
                        "kind": "commit",
                        "sha": (c.get("sha") or "")[:10],
                        "date": author.get("date"),
                    },
                }
            )
    except Exception as exc:
        errors.append(f"commits: {describe(exc)}")

    try:
        npm = http_json(f"https://registry.npmjs.org/{NPM_PKG}/latest", budget)
        latest_npm = npm.get("version")
        if latest_npm:
            items.insert(
                0,
                {
                    "title": f"npm 最新版 {NPM_PKG}@{latest_npm}",
                    "url": f"https://www.npmjs.com/package/{NPM_PKG}/v/{latest_npm}",
                    "meta": {
                        "kind": "npm",
                        "latest": latest_npm,
                        "local_pi_cli": local.get("pi_cli"),
                        "local_npm_package": local.get("npm_package"),
                    },
                },
            )
    except Exception as exc:
        errors.append(f"npm: {describe(exc)}")

    behind = None
    if latest_npm and local.get("pi_cli"):
        behind = latest_npm != local.get("pi_cli")
    status = "ok" if items and not errors else ("partial" if items else "error")
    data = {
        "source": "pi",
        "status": status,
        "items": items,
        "local": local,
        "latest_npm": latest_npm,
        "local_behind": behind,
    }
    if errors:
        data["error"] = "; ".join(errors)
    return data


def fetch_hackernews(days: int) -> dict:
    budget = Budget(SOURCE_BUDGET)
    since = plan_since(days)
    seen: set[str] = set()
    items: list[dict] = []
    errors: list[str] = []
    for query in HN_QUERIES:
        url = plan_hn([query], since)[0]
        try:
            payload = http_json(url, budget)
        except Exception as exc:
            errors.append(f"{query}: {describe(exc)}")
            continue
        for hit in payload.get("hits") or []:
            oid = str(hit.get("objectID") or hit.get("story_id") or "")
            if not oid or oid in seen:
                continue
            seen.add(oid)
            items.append(
                {
                    "title": shorten(hit.get("title") or hit.get("story_title") or "", 150),
                    "url": hit.get("url")
                    or hit.get("story_url")
                    or f"https://news.ycombinator.com/item?id={oid}",
                    "meta": {
                        "hn_id": oid,
                        "hn_url": f"https://news.ycombinator.com/item?id={oid}",
                        "points": hit.get("points"),
                        "num_comments": hit.get("num_comments"),
                        "created_at": hit.get("created_at") or "",
                        "query": query,
                    },
                }
            )
    items.sort(key=lambda it: (it["meta"].get("points") or 0), reverse=True)
    items = items[:30]
    status = "ok" if items and not errors else ("partial" if items else "error")
    data = {"source": "hackernews", "status": status, "items": items, "queries": HN_QUERIES}
    if errors:
        data["error"] = "; ".join(errors)
    return data


def _reddit_items(payload: dict) -> list[dict]:
    out = []
    for child in (payload.get("data") or {}).get("children") or []:
        d = child.get("data") or {}
        permalink = d.get("permalink") or ""
        url = f"https://www.reddit.com{permalink}" if permalink else (d.get("url") or "")
        if not url:
            continue
        out.append(
            {
                "title": shorten(d.get("title") or "", 150),
                "url": url,
                "meta": {
                    "subreddit": d.get("subreddit"),
                    "score": d.get("score"),
                    "num_comments": d.get("num_comments"),
                    "created_utc": d.get("created_utc"),
                    "permalink": permalink,
                },
            }
        )
    return out


def _reddit_rss_items(xml_bytes: bytes, sub: str) -> list[dict]:
    """Atom feed 回退：只有标题/链接/时间可用（无 score 与评论数）。"""
    out = []
    root = ET.fromstring(xml_bytes)
    for entry in root.findall(f"{ATOM}entry"):
        link = entry.find(f"{ATOM}link")
        url = (link.get("href") if link is not None else "") or entry.findtext(f"{ATOM}id") or ""
        title = (entry.findtext(f"{ATOM}title") or "").strip()
        if not title or not url:
            continue
        out.append(
            {
                "title": shorten(title, 150),
                "url": url,
                "meta": {
                    "subreddit": sub,
                    "updated": entry.findtext(f"{ATOM}updated") or "",
                    "feed": "rss",
                },
            }
        )
    return out


def fetch_reddit(days: int) -> dict:
    budget = Budget(SOURCE_BUDGET)
    items: list[dict] = []
    errors: list[str] = []
    used: dict[str, str] = {}
    for sub in REDDIT_SUBS:
        got: list[dict] = []
        for tpl, kind in REDDIT_ENDPOINTS:
            url = tpl.format(sub=sub)
            try:
                body = http_get(url, budget)
                got = (
                    _reddit_items(json.loads(body.decode("utf-8", "replace")))
                    if kind == "json"
                    else _reddit_rss_items(body, sub)
                )
            except json.JSONDecodeError:
                errors.append(f"r/{sub}: 非 JSON（返回 HTML 拦截页）")
                continue
            except Exception as exc:
                errors.append(f"r/{sub}: {describe(exc)}")
                continue
            if got:
                used[sub] = kind
                break
        items.extend(got)
    items.sort(key=lambda it: it["meta"].get("score") or 0, reverse=True)
    items = items[:25]
    status = "ok" if items and not errors else ("partial" if items else "error")
    data = {
        "source": "reddit",
        "status": status,
        "items": items,
        "subreddits": REDDIT_SUBS,
        "endpoints_used": used,
    }
    if errors:
        data["error"] = "; ".join(errors[:6]) + (" …" if len(errors) > 6 else "")
    return data


def _arxiv_items(xml_bytes: bytes, since: dt.datetime) -> list[dict]:
    out = []
    root = ET.fromstring(xml_bytes)
    for entry in root.findall(f"{ATOM}entry"):
        def text(tag: str) -> str:
            node = entry.find(tag)
            return (node.text or "").strip() if node is not None else ""

        published_raw = text(f"{ATOM}published")
        published = None
        if published_raw:
            try:
                published = dt.datetime.fromisoformat(published_raw.replace("Z", "+00:00"))
            except ValueError:
                published = None
        if published and published < since:  # arXiv API 不支持按日期过滤，本地剪
            continue
        cats = {c.get("term") for c in entry.findall(f"{ATOM}category") if c.get("term")}
        if cats and not cats & set(ARXIV_CATS):
            continue
        authors = [
            (a.findtext(f"{ATOM}name") or "").strip() for a in entry.findall(f"{ATOM}author")
        ]
        out.append(
            {
                "title": shorten(text(f"{ATOM}title"), 180),
                "url": text(f"{ATOM}id").replace("http://", "https://", 1),
                "meta": {
                    "authors": [a for a in authors[:4] if a],
                    "published": published_raw,
                    "categories": sorted(cats & set(ARXIV_CATS)),
                    "summary": shorten(text(f"{ATOM}summary"), 240),
                },
            }
        )
    return out


def fetch_arxiv(days: int) -> dict:
    budget = Budget(SOURCE_BUDGET)
    since = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days)
    seen: set[str] = set()
    items: list[dict] = []
    errors: list[str] = []
    for query in ARXIV_QUERIES:
        url = plan_arxiv([query], ARXIV_CATS)[0]
        try:
            parsed = _arxiv_items(http_get(url, budget), since)
        except Exception as exc:
            errors.append(f"{query}: {describe(exc)}")
            continue
        for it in parsed:
            key = it["url"] or it["title"]
            if key in seen:
                continue
            seen.add(key)
            it["meta"]["query"] = query
            items.append(it)
    items.sort(key=lambda it: it["meta"].get("published") or "", reverse=True)
    items = items[:20]
    status = "ok" if items and not errors else ("partial" if items else "error")
    data = {
        "source": "arxiv",
        "status": status,
        "items": items,
        "queries": ARXIV_QUERIES,
        "categories": list(ARXIV_CATS),
    }
    if errors:
        data["error"] = "; ".join(errors)
    return data


def _twitter_items(payload: dict) -> list[dict]:
    out = []
    for raw in payload.get("items") or []:
        if not isinstance(raw, dict):
            continue
        text = raw.get("text") or raw.get("full_text") or raw.get("title") or ""
        tid = raw.get("id") or raw.get("tweet_id") or raw.get("id_str") or ""
        url = raw.get("url") or raw.get("link") or ""
        if not url and tid:
            url = f"https://x.com/i/status/{tid}"
        author = (
            raw.get("author")
            or raw.get("username")
            or raw.get("screen_name")
            or (raw.get("user") or {}).get("screen_name")
            or ""
        )
        if not text and not url:
            continue  # 无正文也无链接的条目直接丢弃
        if author and not str(author).startswith("@"):
            author = f"@{author}"
        out.append(
            {
                "title": shorten(text, 160),
                "url": url,
                "meta": {
                    "author": author,
                    "created_at": raw.get("created_at") or raw.get("createdAt") or "",
                    "likes": raw.get("like_count") or raw.get("favorite_count"),
                    "id": tid,
                },
            }
        )
    return out


def fetch_twitter(days: int) -> dict:
    exe = shutil.which("agent-reach")
    if not exe:
        return empty_source(
            "twitter",
            "agent-reach 未安装（已跳过，不影响其它源）",
            status="degraded",
            queries=TWITTER_QUERIES,
        )
    budget = Budget(SOURCE_BUDGET)
    items: list[dict] = []
    errors: list[str] = []
    channel_error = None
    channel_hint = None
    for query in TWITTER_QUERIES:
        cmd = [exe, "twitter", "search", query, "--limit", str(TWITTER_LIMIT)]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=budget.left(20))
        except subprocess.TimeoutExpired:
            errors.append(f"{query}: timeout")
            continue
        except Exception as exc:
            errors.append(f"{query}: {describe(exc)}")
            continue
        out = (proc.stdout or "").strip()
        if not out:
            errors.append(f"{query}: 空输出 (exit={proc.returncode})")
            continue
        try:
            payload = json.loads(out)
        except json.JSONDecodeError:
            errors.append(f"{query}: 输出非 JSON")
            continue
        if payload.get("ok") is False:
            err = payload.get("error") or {}
            if isinstance(err, dict):
                code, msg, channel_hint = err.get("code"), err.get("message"), err.get("hint")
            else:
                code, msg = None, str(err)
            channel_error = f"{code or 'error'}: {msg}"
            break  # 频道级故障，换查询词也无用
        got = _twitter_items(payload)
        if not got:
            errors.append(f"{query}: ok 但无条目")
        for it in got:
            it["meta"]["query"] = query
            items.append(it)
    if channel_error:
        return empty_source(
            "twitter",
            f"channel unavailable — {shorten(channel_error, 200)}",
            status="degraded",
            queries=TWITTER_QUERIES,
            hint=shorten(channel_hint, 150)
            if channel_hint
            else "先 `agent-reach add twitter`，再 `agent-reach check twitter`",
        )
    status = "ok" if items and not errors else ("partial" if items else "degraded")
    data = {"source": "twitter", "status": status, "items": items, "queries": TWITTER_QUERIES}
    if errors:
        data["error"] = "; ".join(errors)
    return data


SOURCE_LABELS = {
    "pi": "Pi 项目更新",
    "hackernews": "Hacker News",
    "reddit": "Reddit",
    "arxiv": "arXiv",
    "twitter": "X / Twitter",
}

SOURCE_ORDER = ["pi", "hackernews", "reddit", "arxiv", "twitter"]


def print_plan(days: int, total_timeout: int, week: str) -> None:
    """--dry-run：只打印将要请求的 URL/命令，不联网、不写文件。"""
    print(f"# dry-run：目标输出 {OUT_DIR}/{week}.json 与 {week}.md（不写入、不联网）")
    print(f"# 窗口：最近 {days} 天；单请求超时 {REQ_TIMEOUT}s；单源预算 {SOURCE_BUDGET}s；全局兜底 {total_timeout}s")
    print("")
    print(f"# [{SOURCE_LABELS['pi']}] {len([p for p in plan_pi() if not p.startswith('#')])} 次请求 + 本地探测")
    for line in plan_pi():
        print(line if line.startswith("#") else f"GET  {line}")
    print("")
    print(f"# [{SOURCE_LABELS['hackernews']}] {len(HN_QUERIES)} 次请求")
    for url in plan_hn(HN_QUERIES, plan_since(days)):
        print(f"GET  {url}")
    print("")
    print(f"# [{SOURCE_LABELS['reddit']}] {len(REDDIT_SUBS)} 个子版 × {len(REDDIT_ENDPOINTS)} 种取法（top.json → old.reddit → .rss）")
    for url in plan_reddit(REDDIT_SUBS):
        print(f"GET  {url}")
    print("")
    print(f"# [{SOURCE_LABELS['arxiv']}] {len(ARXIV_QUERIES)} 次请求")
    for url in plan_arxiv(ARXIV_QUERIES, ARXIV_CATS):
        print(f"GET  {url}")
    print("")
    print(f"# [{SOURCE_LABELS['twitter']}] {len(TWITTER_QUERIES)} 次调用（best-effort）")
    for cmd in plan_twitter(TWITTER_QUERIES):
        print(f"RUN  {cmd}")


def collect_all(days: int, total_timeout: int) -> dict:
    now = dt.datetime.now(dt.timezone.utc)
    week, week_start = iso_week(now)
    jobs = {
        "pi": (fetch_pi, days),
        "hackernews": (fetch_hackernews, days),
        "reddit": (fetch_reddit, days),
        "arxiv": (fetch_arxiv, days),
        "twitter": (fetch_twitter, days),
    }
    results: dict[str, dict] = {}
    pool = ThreadPoolExecutor(max_workers=len(jobs))
    futures = {pool.submit(fn, arg): name for name, (fn, arg) in jobs.items()}
    try:
        for future in as_completed(futures, timeout=total_timeout):
            name = futures[future]
            try:
                results[name] = future.result()
            except Exception as exc:
                results[name] = empty_source(name, describe(exc))
    except Exception as exc:  # 全局兜底超时
        for future, name in futures.items():
            if name not in results:
                results[name] = empty_source(name, f"global timeout: {describe(exc)}")
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    for name in jobs:
        results.setdefault(name, empty_source(name, "global timeout (60s 兜底触发)"))

    ordered = {name: results[name] for name in SOURCE_ORDER if name in results}
    buckets = {k: [] for k in ("ok", "partial", "degraded", "error")}
    for name, res in ordered.items():
        buckets.setdefault(res.get("status", "error"), []).append(name)
    return {
        "schema_version": 1,
        "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "week": week,
        "week_start": week_start,
        "window_days": days,
        "sources": ordered,
        "summary": {
            "total_items": sum(len(r.get("items") or []) for r in ordered.values()),
            "sources_ok": buckets.get("ok", []),
            "sources_partial": buckets.get("partial", []),
            "sources_degraded": buckets.get("degraded", []),
            "sources_failed": buckets.get("error", []),
            "per_source_counts": {n: len(r.get("items") or []) for n, r in ordered.items()},
        },
    }


def _fail_label(source: dict) -> str:
    """有部分条目时叫“部分失败”，一条都没有就叫“失败”。"""
    return "部分失败" if source.get("items") else "失败"


def _num(value) -> str:
    return "?" if value is None else str(value)


def _fmt_date(value) -> str:
    if isinstance(value, (int, float)):
        try:
            return dt.datetime.fromtimestamp(value, dt.timezone.utc).strftime("%Y-%m-%d")
        except (ValueError, OSError):
            return str(value)
    if isinstance(value, str) and value:
        return value[:10]
    return "?"


def render_markdown(data: dict) -> str:
    src = data["sources"]
    s = data["summary"]
    days = data["window_days"]
    L: list[str] = []
    L.append(f"# 外部信号采集 — {data['week']}")
    L.append("")
    L.append(f"生成时间：{data['generated_at']}　窗口：最近 {days} 天")
    head = f"共采集 {s['total_items']} 条信号（{len(s['sources_ok'])} 源正常 / {len(src)} 源）"
    if s["sources_partial"]:
        head += f"；部分成功：{', '.join(s['sources_partial'])}"
    if s["sources_degraded"]:
        head += f"；降级：{', '.join(s['sources_degraded'])}"
    if s["sources_failed"]:
        head += f"；失败：{', '.join(s['sources_failed'])}"
    L.append(head)
    L.append("")

    # pi
    pi = src.get("pi") or {}
    local = pi.get("local") or {}
    L.append("## Pi 项目更新")
    L.append("")
    L.append(
        f"本机：pi CLI `{local.get('pi_cli') or '未知'}` · npm 包 `{local.get('npm_package') or '未知'}`"
        f" · registry 最新 `{pi.get('latest_npm') or '未知'}`"
    )
    L.append("")
    if pi.get("local_behind") is True:
        L.append("> ⚠️ 本机 CLI 落后于 npm 最新版，值得先看新版本的变更。")
        L.append("")
    elif pi.get("local_behind") is False:
        L.append("> ✅ 本机 CLI 已是 npm 最新版。")
        L.append("")
    if pi.get("error"):
        L.append(f"（{_fail_label(pi)}：{pi['error']}）")
        L.append("")
    pi_items = pi.get("items") or []
    for it in [i for i in pi_items if i["meta"].get("kind") == "npm"]:
        L.append(f"- {it['title']}　{it['url']}")
    rel = [i for i in pi_items if i["meta"].get("kind") == "release"]
    if rel:
        L.append("")
        L.append("**Releases**")
        L.append("")
        for it in rel:
            L.append(f"- `{it['meta'].get('tag')}`（{_fmt_date(it['meta'].get('published_at'))}）{it['title']}")
            L.append(f"  {it['url']}")
    commits = [i for i in pi_items if i["meta"].get("kind") == "commit"]
    if commits:
        L.append("")
        L.append("**最近 commits**")
        L.append("")
        for it in commits:
            L.append(f"- `{it['meta'].get('sha')}`（{_fmt_date(it['meta'].get('date'))}）{it['title']}")
            L.append(f"  {it['url']}")
    if not pi_items:
        L.append("- （无数据）")
    L.append("")

    # HN
    hn = src.get("hackernews") or {}
    L.append("## Hacker News（最近 %d 天；查询：%s）" % (days, "、".join(hn.get("queries") or HN_QUERIES)))
    L.append("")
    if hn.get("error"):
        L.append(f"（{_fail_label(hn)}：{hn['error']}）")
        L.append("")
    for it in hn.get("items") or []:
        m = it["meta"]
        L.append(
            f"- [{_num(m.get('points'))}↑ {_num(m.get('num_comments'))}评] {it['title']}（{_fmt_date(m.get('created_at'))}）"
        )
        L.append(f"  {it['url']}")
        if m.get("hn_url") and m["hn_url"] != it["url"]:
            L.append(f"  讨论：{m['hn_url']}")
    if not hn.get("items"):
        L.append("- （无条目）")
    L.append("")

    # Reddit
    rd = src.get("reddit") or {}
    L.append("## Reddit（%s · 本周 top）" % "、".join(f"r/{x}" for x in (rd.get("subreddits") or REDDIT_SUBS)))
    L.append("")
    if rd.get("error"):
        L.append(f"（{_fail_label(rd)}：{rd['error']}）")
        L.append("")
    used = rd.get("endpoints_used") or {}
    rss_subs = [sub for sub, kind in used.items() if kind == "atom"]
    if rss_subs:
        L.append(f"注：{', '.join('r/' + s for s in rss_subs)} 走 .rss 回退，无 score / 评论数。")
        L.append("")
    for it in rd.get("items") or []:
        m = it["meta"]
        if m.get("score") is None:
            tag = f"r/{m.get('subreddit')}，RSS"
        else:
            tag = f"r/{m.get('subreddit')}，{m.get('score')}↑，{_num(m.get('num_comments'))}评"
        L.append(f"- [{tag}] {it['title']}")
        L.append(f"  {it['url']}")
    if not rd.get("items"):
        L.append("- （无条目）")
    L.append("")

    # arXiv
    ax = src.get("arxiv") or {}
    L.append("## arXiv（%s，最近 %d 天）" % ("/".join(ax.get("categories") or list(ARXIV_CATS)), days))
    L.append("")
    if ax.get("error"):
        L.append(f"（{_fail_label(ax)}：{ax['error']}）")
        L.append("")
    for it in ax.get("items") or []:
        m = it["meta"]
        L.append(f"- [{_fmt_date(m.get('published'))}] {it['title']}")
        L.append(f"  {'、'.join(m.get('authors') or []) or '?'}｜{m.get('summary') or ''}")
        L.append(f"  {it['url']}")
    if not ax.get("items"):
        L.append("- （无条目）")
    L.append("")

    # Twitter
    tw = src.get("twitter") or {}
    L.append("## X / Twitter（查询：%s）" % "、".join(tw.get("queries") or TWITTER_QUERIES))
    L.append("")
    if tw.get("status") in ("degraded", "error"):
        L.append(f"降级：{tw.get('error') or '不可用'}")
        if tw.get("hint"):
            L.append(f"建议：{tw['hint']}")
        L.append("")
    for it in tw.get("items") or []:
        m = it["meta"]
        text = " ".join(x for x in (m.get("author") or "", it["title"]) if x)
        L.append(f"- {text or '(无正文)'}")
        L.append(f"  {it['url']}")
    if not tw.get("items") and tw.get("status") not in ("degraded", "error"):
        L.append("- （无条目）")
    if tw.get("error") and tw.get("items"):
        L.append("")
        L.append(f"（{_fail_label(tw)}：{tw['error']}）")
    L.append("")

    L.append("---")
    L.append("")
    L.append("各源条数：")
    for name, count in s["per_source_counts"].items():
        status = (src.get(name) or {}).get("status", "?")
        L.append(f"- {SOURCE_LABELS.get(name, name)}：{count} 条（{status}）")
    L.append("")
    return "\n".join(L)


def write_outputs(data: dict, out_dir: Path) -> tuple[Path, Path]:
    """原子写入（临时文件 + os.replace），不会留下半截 JSON。"""
    out_dir.mkdir(parents=True, exist_ok=True)
    week = data["week"]
    json_path = out_dir / f"{week}.json"
    md_path = out_dir / f"{week}.md"

    def atomic(path: Path, text: str) -> None:
        fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(text)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    atomic(json_path, json.dumps(data, ensure_ascii=False, indent=2))
    atomic(md_path, render_markdown(data))
    return json_path, md_path


def main() -> int:
    ap = argparse.ArgumentParser(description="采集 pi/agent 工程相关外部信号，产出周报")
    ap.add_argument("--days", type=int, default=7, help="时间窗口天数（默认 7）")
    ap.add_argument("--timeout", type=int, default=60, help="全局兜底超时秒数（默认 60）")
    ap.add_argument("--dry-run", action="store_true", help="只打印将请求的 URL/命令，不联网不写文件")
    ap.add_argument("--out-dir", default=str(OUT_DIR), help=argparse.SUPPRESS)
    args = ap.parse_args()

    week, _ = iso_week(dt.datetime.now(dt.timezone.utc))
    if args.dry_run:
        print_plan(args.days, args.timeout, week)
        return 0

    data = collect_all(args.days, args.timeout)
    json_path, md_path = write_outputs(data, Path(args.out_dir))
    s = data["summary"]
    print(
        f"[collect-signals] {data['week']} 共 {s['total_items']} 条；"
        f"ok={len(s['sources_ok'])} partial={len(s['sources_partial'])} "
        f"degraded={len(s['sources_degraded'])} failed={len(s['sources_failed'])}"
    )
    for name, count in s["per_source_counts"].items():
        src = data["sources"][name]
        note = f" — {src['error']}" if src.get("error") else ""
        print(f"  {name:11s} {count:3d} 条  {src.get('status', '?'):9s}{note}")
    print(f"  → {json_path}")
    print(f"  → {md_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
