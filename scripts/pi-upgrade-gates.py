#!/usr/bin/env python3
"""Upgrade gates and isolated settings capture used by documented backup/restore commands."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import struct
import subprocess
import sys
import signal
import time
import tempfile
import uuid


def summary():
    ids = [row.get("snapshot_id") for row in map(json.loads, filter(str.strip, sys.stdin))
           if row.get("message_type") == "summary"]
    if len(ids) != 1 or not isinstance(ids[0], str) or not re.fullmatch(r"[0-9a-f]{8,64}", ids[0]):
        sys.exit("backup 没有唯一的 snapshot_id")
    print(ids[0])


def snapshot_metadata(host, tag, selected, paths, rows):
    if not re.fullmatch(r"[0-9a-f]{8,64}", selected):
        sys.exit("快照 ID 必须是保存的十六进制 ID，不能用 latest/标签")
    if len(rows) != 1:
        sys.exit("本次成功 ID 必须唯一")
    row = rows[0]
    if not row["id"].startswith(selected):
        sys.exit("快照 ID 不符")
    if row["hostname"] != host or sorted(row["paths"]) != sorted(paths):
        sys.exit("快照 host/paths 不符")
    if tag not in row.get("tags", []):
        sys.exit("快照标签不符")
    return row["id"]


def snapshot_metadata_input(host, tag, selected, *paths):
    print(snapshot_metadata(host, tag, selected, paths, json.load(sys.stdin)))


def config(file):
    regular(Path(file), Path(file).parent)
    data = json.loads(Path(file).read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("packages"), list):
        raise ValueError("配置必须是对象且 packages 必须是列表")
    if "defaultProjectTrust" in data:
        raise ValueError("配置不能含已否决的 defaultProjectTrust")
    return data


def pin(file):
    if Path(file).is_symlink() or not Path(file).is_file():
        sys.exit("settings.json 必须是快照内的常规文件，不能是符号链接")
    data = config(file)
    packages = data.get("packages")
    if not isinstance(packages, list):
        sys.exit("packages 必须是列表")
    sources = [entry.get("source") if isinstance(entry, dict) else entry for entry in packages]
    pins = [source for source in sources if isinstance(source, str)
            and (source == "npm:pi-knowledge" or source.startswith("npm:pi-knowledge@"))]
    if pins != ["npm:pi-knowledge@0.12.0"]:
        sys.exit("pi-knowledge 必须恰好一条且是 npm:pi-knowledge@0.12.0，实际 %r" % pins)
    print("settings.json 已回到 npm:pi-knowledge@0.12.0")


def capture(file, directory):
    source, dest = Path(file), Path(directory)
    link = os.readlink(source) if source.is_symlink() else None
    content = source.read_bytes()
    mode = stat.S_IMODE(source.stat().st_mode) & 0o777
    # Capture the target's mode as well as its bytes; umask must not widen access.
    with (dest / "settings.json").open("xb") as stream:
        os.fchmod(stream.fileno(), mode)
        stream.write(content)
    # A mode cannot express an ACL, so the capture carries the source ACL verbatim: applied to
    # the copy now (or refused here), recorded in the manifest, re-applied by `restore_config`.
    apply_acl(resolve(source), dest / "settings.json")
    record = {"source": file, "link_target": link, "mode": mode,
              "sha256": hashlib.sha256(content).hexdigest(),
              "acl": acl_text(resolve(source))}
    with (dest / "manifest.json").open("x", encoding="utf-8") as stream:
        json.dump(record, stream)
    captured(directory)


def captured(directory):
    dest = Path(directory)
    if dest.is_symlink() or not dest.is_dir():
        sys.exit("配置捕获目录不能是符号链接")
    for name in ("manifest.json", "settings.json"):
        if (dest / name).is_symlink() or not (dest / name).is_file():
            sys.exit("配置捕获必须是快照内的常规文件")
    record = json.loads((dest / "manifest.json").read_text(encoding="utf-8"))
    if stat.S_IMODE((dest / "settings.json").stat().st_mode) != record["mode"]:
        sys.exit("快照 settings.json 权限不符")
    if hashlib.sha256((dest / "settings.json").read_bytes()).hexdigest() != record["sha256"]:
        sys.exit("快照 settings.json SHA256 不符")
    if "acl" in record:
        if acl_text(dest / "settings.json") != record["acl"]:
            sys.exit("快照 settings.json 的 ACL 与 manifest 不符")
    elif extended_acl(acl_text(dest / "settings.json")):
        sys.exit("快照 settings.json 带未记录的 ACL")
    pin(dest / "settings.json")


def capture_path(home, *paths):
    rows = json.load(sys.stdin)
    if len(rows) != 1:
        sys.exit("捕获路径需要唯一快照")
    extras = set(rows[0]["paths"]) - set(paths)
    if not extras:
        return  # Legacy snapshots are usable only when settings.json is a regular file.
    if len(extras) != 1 or not re.fullmatch(re.escape(home) + r"/tmp/knowledge-settings\.[A-Za-z0-9]+", next(iter(extras))):
        sys.exit("快照配置捕获路径不符")
    print(next(iter(extras)))


@contextlib.contextmanager
def open_db(root):
    file = regular(Path(root) / "knowledge.db", Path(root))
    # Validate a private copy and never the source directory: opening the source - even
    # read-only - makes SQLite create `knowledge.db-shm` (and a `-wal`) next to it. Those
    # files then were listed as required members by the verifier that had just created them,
    # so a clean snapshot failed with "快照缺少计划文件成员" and a backup left an -shm behind
    # that made the documented rollback refuse to run. The copy includes the WAL, because its
    # committed pages are part of the database.
    with tempfile.TemporaryDirectory(prefix="pi-kb-check.") as scratch:
        copy = Path(scratch) / "knowledge.db"
        shutil.copyfile(file, copy)
        wal = Path(str(file) + "-wal")
        if wal.is_file() and not wal.is_symlink():
            shutil.copyfile(wal, Path(str(copy) + "-wal"))
        buffer = sqlite3.connect(":memory:")
        deadline = time.monotonic() + 5

        def progress(*_):
            if time.monotonic() > deadline:
                raise ValueError("SQLite 一致性副本超时；先停 Pi 再备份")
        try:
            with contextlib.closing(sqlite3.connect(copy.as_uri() + "?mode=ro", uri=True, timeout=0)) as source:
                source.backup(buffer, pages=256, progress=progress, sleep=0.01)
        except BaseException:
            buffer.close()
            raise
        try:
            yield buffer
        finally:
            buffer.close()


def vectors(root):
    planned = []
    with open_db(root) as con:
        rows = con.execute("select id,chunk_count,embedding_dimension from knowledge_bases").fetchall()
        for kb_id, stored_count, dimension in rows:
            count = con.execute("select count(*) from chunks where kb_id=?", (kb_id,)).fetchone()[0]
            if count != stored_count:
                sys.exit("向量闸门：chunk_count 不符：%s" % kb_id)
            if count == 0:
                continue
            if not isinstance(kb_id, str) or not re.fullmatch(r"[^/\\.][^/\\]*", kb_id) or kb_id in (".", ".."):
                sys.exit("向量闸门：不安全的知识库 ID")
            file = Path(root) / "vectors" / (kb_id + ".bin")
            if not file.is_file() or file.is_symlink() or file.parent.is_symlink():
                sys.exit("向量闸门：缺少普通向量文件：%s" % file)
            with file.open("rb") as stream:
                header = stream.read(8)
            if len(header) != 8 or struct.unpack("<II", header) != (count, dimension):
                sys.exit("向量闸门：count/dimension 不符：%s" % file)
            if not dimension or file.stat().st_size != 8 + count * dimension * 4:
                sys.exit("向量闸门：向量文件长度不符：%s" % file)
            planned.append(str(file))
    return planned


def vector_plan(root):
    print(json.dumps(vectors(root)))


def members(planned):
    expected = set(json.loads(planned))
    actual = {row.get("path") for row in map(json.loads, filter(str.strip, sys.stdin))
              if row.get("type") == "file"}
    missing = expected - actual
    if missing:
        sys.exit("快照缺少计划向量文件：" + ", ".join(sorted(missing)))


def knowledge(root):
    required = {
        "schema_version": "version".split(),
        "knowledge_bases": "id name description source_path source_type source_options created_at updated_at chunk_count file_count embedding_model embedding_signature embedding_dimension status".split(),
        "chunks": "id kb_id content_hash content content_tokenized file_path file_type start_line end_line metadata_json indexed_at".split(),
        "indexing_jobs": "kb_id operation status phase message started_at updated_at last_progress_at processed_files processed_chunks total_files skipped_total added_chunks removed_chunks unchanged_chunks error_message".split(),
        "symbols": "id kb_id name normalized_name kind file_path file_type start_line end_line container_name signature text metadata_json indexed_at".split(),
        "chunks_fts": "content_tokenized".split(),
    }
    with open_db(root) as con:
        verdict = con.execute("pragma quick_check").fetchone()[0]
        if verdict != "ok":
            sys.exit("回滚中止：quick_check 是 %r" % verdict)
        tables = {row[0] for row in con.execute("select name from sqlite_master where type='table'")}
        missing = sorted(set(required) - tables)
        if missing:
            sys.exit("回滚中止：缺少知识库的表 " + ", ".join(missing))
        for table, columns in required.items():
            actual = {row[1] for row in con.execute("pragma table_info(%s)" % table)}
            absent = sorted(set(columns) - actual)
            if absent:
                sys.exit("回滚中止：%s 缺少列 %s" % (table, ", ".join(absent)))
        versions = con.execute("select version from schema_version").fetchall()
        if versions != [(5,)]:
            sys.exit("回滚中止：0.12.0 需要 schema_version=5 的唯一记录，实际 %r" % versions)
        if con.execute("pragma foreign_key_check").fetchall():
            sys.exit("回滚中止：知识库有外键损坏")
        sql = con.execute("select sql from sqlite_master where name='chunks_fts'").fetchone()[0]
        compact = re.sub(r"\s+", "", sql).lower()
        expected = "createvirtualtablechunks_ftsusingfts5(content_tokenized,content=chunks,content_rowid=rowid)"
        if compact != expected:
            sys.exit("回滚中止：FTS 必须关联 chunks 的 content_tokenized/rowid")
        triggers = {row[0] for row in con.execute("select name from sqlite_master where type='trigger' and tbl_name='chunks'")}
        if not {"chunks_ai", "chunks_ad", "chunks_au"} <= triggers:
            sys.exit("回滚中止：FTS 缺少同步触发器")
        probe = sqlite3.connect(":memory:")
        con.backup(probe)
        try:
            probe.execute("insert into chunks_fts(chunks_fts, rank) values('integrity-check', 1)")
        except sqlite3.DatabaseError as error:
            sys.exit("回滚中止：FTS 完整性或同步检查失败（%s）" % error)
        token = "rollbackprobe" + uuid.uuid4().hex
        probe.execute("insert into knowledge_bases(id,name,created_at,updated_at) values(?,?,0,0)", (token, token))
        probe.execute("insert into chunks(id,kb_id,content_hash,content,content_tokenized,file_path,indexed_at) values(?,?,?,?,?,?,0)",
                      (token, token, token, token, token, token))
        rowid = probe.execute("select rowid from chunks where id=?", (token,)).fetchone()[0]
        def matches(word):
            return probe.execute("select rowid from chunks_fts where chunks_fts match ?", (word,)).fetchall()
        if matches(token) != [(rowid,)]:
            sys.exit("回滚中止：FTS INSERT 同步失败")
        newer = token + "updated"
        probe.execute("update chunks set content_tokenized=? where id=?", (newer, token))
        if matches(token) or matches(newer) != [(rowid,)]:
            sys.exit("回滚中止：FTS UPDATE 同步失败")
        probe.execute("delete from chunks where id=?", (token,))
        if matches(newer):
            sys.exit("回滚中止：FTS DELETE 同步失败")
        probe.close()
    vectors(root)
    print("knowledge.db 可用，schema/FTS/向量一致")

def truncate(file):
    fd = os.open(file, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            sys.exit("refusing: 向量必须是只有一个硬链接的普通文件")
        os.ftruncate(fd, info.st_size // 2)
        print(os.fstat(fd).st_size)
    finally:
        os.close(fd)


def resolve(path):
    """Resolve a path before it is judged or archived.

    A symlink is a legal deployment shape: `~/.config/cortexkit` is a link to the repository
    copy on this machine, and `magic-context-storage/` or `.pi/knowledge/` may be links too.
    Restic archives a symlink as a link instead of its contents, so every gate works on the
    resolved path and `snapshot_paths` lists each linked directory separately.
    """
    return Path(os.path.realpath(path))


def regular(file, boundary, nonempty=True):
    file, boundary = Path(file), Path(boundary)
    if ".." in file.relative_to(boundary).parts:
        raise ValueError("快照资产路径不能越界：%s" % file)
    if file.is_symlink():
        raise ValueError("快照资产文件不能是符号链接：%s" % file)
    file, boundary = resolve(file), resolve(boundary)
    if ".." in file.relative_to(boundary).parts:
        raise ValueError("快照资产路径解析后越界：%s" % file)
    if not file.is_file() or (nonempty and file.stat().st_size == 0):
        raise ValueError("缺少非空常规文件：%s" % file)
    return file


def digest(file):
    with Path(file).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def restic(repo, *args):
    return subprocess.check_output(["restic", "-r", repo, *map(str, args)], text=True)


def private_tmp(prefix):
    parent = Path.home() / "tmp"
    parent.mkdir(exist_ok=True)
    return tempfile.TemporaryDirectory(prefix=prefix, dir=parent)


def snapshot_paths(profile, home):
    """The exact paths Restic has to record, symlinks resolved.

    `backup` and `snapshot` both build their list here, so the identity check compares against
    what was really archived instead of against an unresolved path Restic stored as a link.
    A linked asset directory needs its own entry: Restic stores `magic-context-storage` or
    `.pi/knowledge` as a link when they point somewhere else, so the tree behind the link is
    never archived unless it is listed too - and the restore then lacks every resolved asset.
    """
    home = resolve(home)
    live, settings = live_paths(home)
    if profile == "general":
        agent = resolve(home / ".pi/agent")
        listed = [agent, resolve(home / ".config/cortexkit")]
        storage = agent / "magic-context-storage"
        if storage.is_symlink():
            listed.append(resolve(storage))
    else:
        listed = [live, settings]
    return list(dict.fromkeys(str(path) for path in listed))


def live_paths(home):
    """The live knowledge directory and settings path; only directories are resolved.

    `settings.json` itself stays unresolved so a symlinked settings file is still detected and
    captured into a private regular file; its parent is resolved, so the archived path never has
    a link in it.
    """
    home = resolve(home)
    return resolve(home / ".pi/knowledge"), resolve(home / ".pi/agent") / "settings.json"


def assets(profile, home, root, capture_dir=None):
    home, root = resolve(home), Path(root)
    at = lambda path: root / str(path).lstrip("/") if root != Path("/") else path
    agent, kb = resolve(home / ".pi/agent"), resolve(home / ".pi/knowledge")
    files, empty_ok = [], set()
    if profile == "general":
        configdir = resolve(home / ".config/cortexkit")
        storage = resolve(agent / "magic-context-storage")
        for folder in (agent, configdir, storage):
            if not at(folder).is_dir():
                raise ValueError("缺少资产目录：%s" % at(folder))
        files = [agent / "AGENTS.md", agent / "settings.json",
                 configdir / "magic-context.jsonc"]
        if not any((at(storage) / name).is_file() and not (at(storage) / name).is_symlink()
                   and (at(storage) / name).stat().st_size for name in ("context.db", "state.sqlite")):
            raise ValueError("MC 缺少非空常规状态库 context.db 或 state.sqlite")
        for path in sorted(at(storage).rglob("*")):
            if path.is_symlink():
                raise ValueError("MC 状态文件不能含符号链接：%s" % path)
            if not path.is_file() and not path.is_dir():
                raise ValueError("MC 存储含不支持的文件类型：%s" % path)
            if path.is_file():
                member = storage / path.relative_to(at(storage))
                files.append(member)
                empty_ok.add(str(member))  # zero-byte members are listed and required, not fixed
        config(at(agent / "settings.json"))
    else:
        knowledge(at(kb))
        files = [kb / "knowledge.db"]
        wal = kb / "knowledge.db-wal"
        # A checkpointed WAL is legitimately zero bytes and is still a required member; -shm is
        # never one, because SQLite rebuilds it on open and a verifier would create it itself.
        empty_ok.add(str(wal))
        if os.path.lexists(at(wal)):
            files.append(wal)
        for file in vectors(at(kb)):
            files.append(Path(file) if root == Path("/") else Path("/") / Path(file).relative_to(root))
        settings = live_paths(home)[1]
        if capture_dir:
            saved = at(Path(capture_dir))
            captured(saved)
            record = json.loads((saved / "manifest.json").read_text())
            link = at(settings)
            if record["source"] != str(settings) or not link.is_symlink() or os.readlink(link) != record["link_target"]:
                raise ValueError("settings.json 目标与捕获记录不符")
            files += [Path(capture_dir) / "settings.json", Path(capture_dir) / "manifest.json"]
        else:
            pin(at(settings))
            files.append(settings)
    plan = {}
    for path in files:
        file = regular(at(path), root, nonempty=str(path) not in empty_ok)
        plan[str(path)] = {"sha256": digest(file), "size": file.stat().st_size,
                           "mode": stat.S_IMODE(file.stat().st_mode)}
    return plan


def verify_snapshot(repo, selected, profile, home, target, plan=None):
    if not re.fullmatch(r"[0-9a-f]{8,64}", selected):
        raise ValueError("快照 ID 必须是保存的十六进制 ID")
    home = resolve(home)
    paths = snapshot_paths(profile, home)
    rows = json.loads(restic(repo, "snapshots", selected, "--json"))
    extra = set(rows[0]["paths"]) - set(paths) if len(rows) == 1 else set()
    capture_dir = None
    if profile == "knowledge" and extra:
        if len(extra) != 1 or not re.fullmatch(re.escape(str(home)) + r"/tmp/knowledge-settings\.[A-Za-z0-9_]+", next(iter(extra))):
            raise ValueError("快照配置捕获路径不符")
        capture_dir = next(iter(extra))
        paths.append(capture_dir)
    tag = "pre-upgrade" if profile == "general" else "pre-knowledge-upgrade"
    full_id = snapshot_metadata(os.uname().nodename, tag, selected, paths, rows)
    target = Path(target)
    if target.is_symlink() or not target.is_dir() or any(target.iterdir()):
        raise ValueError("还原目标必须是本次新建的空目录")
    restic(repo, "restore", full_id, "--target", target)
    with contextlib.redirect_stdout(sys.stderr):
        actual = assets(profile, home, target, capture_dir)
    if plan is not None and actual != plan:
        raise ValueError("快照资产 SHA256/权限/成员与预检计划不符")
    listing = [json.loads(line) for line in restic(repo, "ls", full_id, "--json").splitlines() if line.strip()]
    members_found = {row.get("path") for row in listing if row.get("type") == "file"}
    if set(actual) - members_found:
        raise ValueError("快照缺少计划文件成员")
    return full_id, capture_dir


def backup_gate(args):
    home = resolve(args.home)
    paths = list(snapshot_paths(args.profile, home))
    with contextlib.ExitStack() as stack:
        capture_dir = None
        if args.profile == "knowledge" and Path(paths[1]).is_symlink():
            capture_dir = stack.enter_context(private_tmp("knowledge-settings."))
            with contextlib.redirect_stdout(sys.stderr):
                capture(paths[1], capture_dir)
            paths.append(capture_dir)
        with contextlib.redirect_stdout(sys.stderr):
            plan = assets(args.profile, home, Path("/"), capture_dir)
        tag = "pre-upgrade" if args.profile == "general" else "pre-knowledge-upgrade"
        output = restic(args.repo, "backup", *paths, "--tag", tag, "--json")
        ids = [row.get("snapshot_id") for row in map(json.loads, output.splitlines())
               if row.get("message_type") == "summary"]
        if len(ids) != 1 or not isinstance(ids[0], str):
            raise ValueError("backup 没有唯一的 snapshot_id")
        target = stack.enter_context(private_tmp("pi-snapshot-check."))
        full_id, _ = verify_snapshot(args.repo, ids[0], args.profile, home, target, plan)
    print(full_id)


def target_shape(target):
    """A configuration target must be a regular file in an unlinked directory.

    Split from `target_check` because recovery has to run even when the live configuration carries
    an ACL that a previous restore applied: refusing the shape is about the deployment, refusing
    the ACL is about writing a new file over someone else's access rules.
    """
    target = Path(target)
    if target.is_symlink() or (target.exists() and not target.is_file()):
        raise ValueError("配置目标必须是普通文件，拒绝目录与符号链接：%s" % target)
    if target.parent.resolve() != target.parent.absolute():
        raise ValueError("配置目标父目录不能含符号链接")
    return target


def target_check(target):
    target = target_shape(target)
    for path in (target.parent, target) if target.exists() else (target.parent,):
        if acl_entries(path):
            raise ValueError("配置目标或父目录带 ACL；不支持保留 ACL，请先人工处理：%s" % path)
    return target


def acl_entries(path):
    """The ACL entries mode bits cannot express; empty for a file without an extended ACL.

    `getfacl` is the reader of record: it also shows a default ACL, which a mode-only copy drops.
    Extended means anything beyond the base `user::`/`group::`/`other::` triple - a named user or
    group, a `mask::`, or a `default:` entry.
    """
    return extended_acl(acl_text(path))


def acl_text(path):
    """The canonical ACL `getfacl -cp` prints for a path, comment lines removed."""
    try:
        result = subprocess.run(["getfacl", "-cp", "--", str(path)], text=True,
                                capture_output=True, check=False)
    except OSError:
        # No getfacl on this machine: fall back to the xattr names, which is weaker but closed.
        return sorted(name for name in os.listxattr(path) if name.startswith("system.posix_acl_"))
    if result.returncode:
        raise ValueError("读不到 ACL：%s（%s）" % (path, result.stderr.strip()))
    return [line.strip() for line in result.stdout.splitlines()
            if line.strip() and not line.strip().startswith("#")]


def extended_acl(entries):
    extended = []
    for entry in entries:
        kind, _, qualifier = entry.partition(":")
        if kind in ("default", "mask") or qualifier.split(":")[0]:
            extended.append(entry)
    return extended


def apply_acl(source, target):
    """Reproduce a source ACL on `target` verbatim, or refuse the restore.

    A mode cannot express `group::---` plus a named reader, so the capture branch used to copy
    bytes and the mode only and the restored file came back with `group::r--`. `setfacl
    --set-file` writes the entries exactly and the result is compared with the source, so a
    partial or refused application fails loudly instead of widening access.
    """
    entries = acl_text(source)
    if not extended_acl(entries):
        return
    try:
        result = subprocess.run(["setfacl", "--set-file=-", str(target)],
                                input="\n".join(entries) + "\n", text=True,
                                capture_output=True, check=False)
    except OSError as error:
        raise ValueError("该配置不支持自动还原：无法执行 setfacl（%s）；请先人工处理 %s"
                         % (error, source))
    if result.returncode:
        raise ValueError("该配置不支持自动还原：无法把源 ACL 写到 %s（%s）"
                         % (target, result.stderr.strip()))
    if acl_text(target) != entries:
        raise ValueError("该配置不支持自动还原：ACL 无法原样应用（%s）" % target)


def restore_config(source, target, boundary=None, validate=config):
    source, target = Path(source), target_check(target)
    source = regular(source, Path(boundary) if boundary else source.parent)
    validate(source)
    mode = stat.S_IMODE(source.stat().st_mode) & 0o777
    original = target.stat() if target.exists() else None
    if original:
        mode &= stat.S_IMODE(original.st_mode)
    fd, temporary = tempfile.mkstemp(prefix=target.name + ".new.", dir=target.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), mode)
            stream.write(source.read_bytes())
            stream.flush()
            os.fsync(stream.fileno())
        # The source ACL belongs to the configuration: reproduce it on the staged file or refuse,
        # so a restored `group::---` never comes back as `group::r--`.
        apply_acl(source, temporary)
        validate(temporary)
        target_check(target)
        current = target.stat() if target.exists() else None
        if current != original:
            raise ValueError("配置目标在校验后发生变化")
        os.replace(temporary, target)
    finally:
        if os.path.lexists(temporary):
            os.unlink(temporary)


def doctor_report():
    parent = Path.home() / "tmp"
    parent.mkdir(exist_ok=True)
    fd, file = tempfile.mkstemp(prefix=time.strftime("doctor-%Y%m%dT%H%M%S-"), suffix=".json", dir=parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            subprocess.run(["node", str(Path(__file__).resolve().with_name("pi-doctor.mjs")), "--json"],
                           stdout=stream, check=True)
            stream.flush()
            os.fsync(stream.fileno())
        if not isinstance(json.loads(regular(Path(file), parent).read_text()), dict):
            raise ValueError("体检报告必须是 JSON 对象")
    except BaseException:
        os.unlink(file)
        raise
    print("体检报告：%s" % file)


def knowledge_production():
    resolved = subprocess.check_output(["node", "--input-type=module", "-e",
        'import { getDefaultKnowledgeDir } from "./npm/node_modules/pi-knowledge/dist/src/storage/sqlite.js"; '
        'console.log(getDefaultKnowledgeDir())'], cwd=Path(__file__).resolve().parents[1], text=True).strip()
    if resolved != str(Path.home() / ".pi/knowledge"):
        raise ValueError("知识库目录不符：%s" % resolved)
    print("知识库目录已核对：%s" % resolved)


def sync_config(source, target):
    source, target = regular(Path(source), Path(source).parent), target_check(target)
    if resolve(target).exists() and os.path.samefile(source, resolve(target)):
        print("配置是同一个文件，无需同步")
        return
    restore_config(source, target, validate=lambda _: None)


def generation(path):
    """A generation is only real when the link name matches and it resolves to a system tree.

    `/nix/var/nix/profiles/system-2-link` pointing at a regular file used to count as generation
    2, so the gate printed `current=2 highest=2` and allowed `test --rollback`. A real tree is a
    directory carrying the system payload: `kernel` or `nixos-version` (and `nixos` on profiles
    that ship it). No fixed file set is required - this machine's 26.05 generations have `kernel`
    and `nixos-version` but no `nixos` file, and requiring `nixos` rejected all of them.
    """
    path = Path(path)
    match = re.fullmatch(r"system-(\d+)-link", path.name)
    if not match or not path.is_symlink():
        return None
    try:
        tree = path.resolve(strict=True)
    except OSError:
        return None
    if not tree.is_dir():
        return None
    if not any((tree / marker).exists() for marker in ("kernel", "nixos-version", "nixos")):
        return None
    return int(match[1])


def profile_link(profile, name="system"):
    """The generation link a profile entry points at, compared after resolving both sides.

    `readlink(profile/system)` was reduced to its basename, so a `system` link pointing at
    `elsewhere/system-3-link` printed `current=3 highest=3` from the local generation 3 and let
    the rollback run even when that link resolved to a plain file. Both directories are resolved
    with `realpath` and compared: the target has to be a generation link in this profile.
    """
    profile = Path(profile)
    target = Path(os.readlink(profile / name))
    if not target.is_absolute():
        target = profile / target
    if resolve(target.parent) != resolve(profile):
        raise ValueError("%s 必须指向本 profile 内的 system-<编号>-link，实际 %s" % (name, target))
    return target


def nix_check(profile="/nix/var/nix/profiles", active=None):
    profile = Path(profile)
    try:
        current = generation(profile_link(profile))
    except OSError:
        current = None
    generations = {number for path in profile.glob("system-*-link")
                   if (number := generation(path)) is not None}
    if current is None or current not in generations:
        raise ValueError("无法读出代际编号或当前代际不是有效的 system 目录")
    print("current=%s highest=%s" % (current, max(generations)))
    if active is None:
        if current != max(generations):
            raise ValueError("当前不是最高代；请显式选择 GEN")
        return
    others = set(generations) - {current}
    if not others:
        raise ValueError("找不到非当前的代际")
    if not Path(active).is_symlink() or not Path(active).exists():
        raise ValueError("读不到 %s" % active)
    want = (profile / ("system-%s-link" % max(others))).resolve(strict=True)
    actual = Path(active).resolve(strict=True)
    print("active=%s want=%s" % (actual, want))
    if actual != want:
        raise ValueError("激活的不是上一代（非当前代际里 id 最大的那一代）")


def git_rollback(repo, action, selected):
    repo = Path(repo).resolve(strict=True)
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=repo, env=env, text=True)
    if Path(git("rev-parse", "--show-toplevel").strip()).resolve() != repo:
        raise ValueError("工作目录必须是指定仓库的根目录")
    if action == "restore":
        git("restore", "--", selected)
    elif action == "revert":
        git("revert", "--no-edit", "--", selected)
    else:
        raise ValueError("Git 回滚只支持 restore/revert")


def archive_check(directory, *files):
    directory = Path(directory).resolve(strict=True)
    names = []
    for name in files:
        # Compare every name in one normalised form: `x.bak` and `./x.bak` are the same file, and
        # comparing the raw strings let `archive-check DIR x ./x.bak` exit 0 after renaming the
        # only `x.bak` to `x.bak.bak`.
        normalized = os.path.normpath(name)
        if Path(normalized).is_absolute() or ".." in Path(normalized).parts or normalized in ("", "."):
            raise ValueError("归档文件必须在指定目录内：%s" % name)
        if normalized in names:
            raise ValueError("归档文件不能重复：%s 是同一路径的另一种写法" % normalized)
        names.append(normalized)
    planned = []
    for name in names:
        file = directory / name
        backup = Path(str(file) + ".bak")
        # The whole batch is checked before anything is renamed: a conflict anywhere means no
        # rename at all, so a failed run can never leave a half-renamed directory behind.
        if name.endswith(".bak") and name[:-4] in names:
            raise ValueError("归档批内冲突：%s 与 %s 互为原名与 .bak" % (name, name[:-4]))
        if os.path.lexists(str(backup) + ".bak"):
            raise ValueError("归档目录已有 %s；状态不明确，拒绝继续" % (str(backup) + ".bak"))
        if os.path.lexists(file) and os.path.lexists(backup):
            raise ValueError("归档原名与 .bak 同时存在，拒绝覆盖")
        selected = file if os.path.lexists(file) else backup
        regular(selected, directory)
        planned.append((file, backup, selected == file))
    completed = []
    try:
        for file, backup, needed in planned:
            if needed:
                os.rename(file, backup)
                completed.append((file, backup))
            regular(backup, directory)
    except BaseException:
        for file, backup in reversed(completed):
            os.rename(backup, file)
        raise
    print("归档重命名与存在性检查通过")


@contextlib.contextmanager
def uninterrupted():
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM})
    try:
        yield
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)


def exclusive_db(directory):
    # `BEGIN EXCLUSIVE` only catches an active writer. A WAL reader stays in_transaction and
    # this still succeeds, so it is a second check and never the precondition: `quiet()` decides.
    file = regular(Path(directory) / "knowledge.db", Path(directory))
    con = sqlite3.connect(file.resolve().as_uri() + "?mode=rw", uri=True, timeout=0)
    try:
        con.execute("BEGIN EXCLUSIVE")
    except sqlite3.DatabaseError:
        con.close()
        raise ValueError("知识库仍被占用；退出所有 Pi 与索引进程后重试")
    return con


def quiet(directory, force=False):
    """Require a stopped Pi instead of fighting WAL semantics.

    A reader leaves `-shm` behind and `BEGIN EXCLUSIVE` does not block it, so an open reader used
    to pass the write lock, the live database was swapped anyway and the reader kept reading a
    database nothing else could see. The precondition is therefore observable state: no `-shm`,
    and an absent or empty `-wal`. `--force-after-stop` is the explicit override an operator
    passes after confirming Pi exited and reading the leftover files as a crashed session.
    """
    if force:
        return
    directory = Path(directory)
    signs = []
    for suffix in ("-shm", "-wal"):
        path = Path(str(directory / "knowledge.db") + suffix)
        if not os.path.lexists(path):
            continue
        try:
            active = suffix == "-shm" or path.stat().st_size > 0
        except OSError:
            active = True
        if active:
            signs.append(str(path))
    if signs:
        raise ValueError("检测到 WAL 活动迹象（%s）：先退出所有 Pi 与索引进程，确认 -shm/-wal 消失后"
                         "重试；确认已停 Pi 可加 --force-after-stop 明确覆盖" % ", ".join(signs))


@contextlib.contextmanager
def restore_lock(home):
    """Only the lock holder may write or delete the transaction journal.

    Two concurrent rollbacks used to interleave: A wrote the journal, paused, B "recovered from"
    that journal and deleted it, and A kept going with no journal left. The lock file sits next
    to the journal, outside the directories that are renamed, and is never unlinked (unlinking a
    lock file re-opens the race it exists to close).
    """
    file = Path(home) / ".pi/knowledge-restore.lock"
    fd = os.open(file, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise ValueError("另一个回滚进程持有 %s；等它结束后重试，不要删除锁文件" % file)
        yield
    finally:
        os.close(fd)


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def recover_knowledge(home, journal, force=False):
    """Roll an unfinished transaction back, with the same precondition as a fresh rollback.

    Recovery moves the live library aside exactly like a first rollback, so a reader that is
    still transacting would keep reading a version nothing else can see: `quiet()` used to be
    skipped on this path entirely. It runs here too, before any rename, and only
    `--force-after-stop` overrides it.
    """
    record = json.loads(regular(journal, home / ".pi").read_text())
    suffix = record["suffix"]
    if not re.fullmatch(r"[a-f0-9]{32}", suffix):
        raise ValueError("恢复日志后缀无效；保留现场并人工恢复")
    live, settings = live_paths(home)
    quiet(live, force)
    # Shape only: a configuration that already carries an ACL (a previous restore may have applied
    # one) must not block the recovery that puts the previous version back.
    settings = target_shape(settings)
    old = Path(str(live) + ".pre-restore." + suffix)
    config_old = Path(str(settings) + ".pre-restore." + suffix)
    with uninterrupted(), contextlib.ExitStack() as locks:
        if old.exists():
            if live.exists():
                locks.enter_context(contextlib.closing(exclusive_db(live)))
            with contextlib.closing(exclusive_db(old)):
                if live.exists():
                    os.rename(live, Path(str(live) + ".failed-restore." + suffix))
                os.rename(old, live)
        if config_old.exists():
            os.rename(config_old, settings)
        elif not record["settings_existed"] and settings.exists():
            settings.unlink()
        sync_directory(live.parent)
        sync_directory(settings.parent)
        journal.unlink()
        sync_directory(journal.parent)
    print("已按日志恢复升级后的库与配置；确认退出 Pi 后重新执行回滚", file=sys.stderr)


def restore_knowledge(args):
    home = resolve(args.home)
    with restore_lock(home):
        restore_locked(args, home)


def restore_locked(args, home):
    live, settings = live_paths(home)
    journal = home / ".pi/knowledge-restore.json"
    # An unfinished journal is handled first: recovery is the only path that puts a half-swapped
    # deployment back, and it must not be skipped because of a state that same swap produced.
    if os.path.lexists(journal):
        recover_knowledge(home, journal, args.force_after_stop)
        raise ValueError("已恢复上次未完成事务；本次未开始新回滚")
    target_check(settings)  # All target failures must precede moving the live database.
    if live.is_symlink() or not live.is_dir():
        raise ValueError("现用知识库必须是普通目录")
    quiet(live, args.force_after_stop)
    suffix = uuid.uuid4().hex
    old, settings_old = Path(str(live) + ".pre-restore." + suffix), Path(str(settings) + ".pre-restore." + suffix)
    with private_tmp("knowledge-restore.") as target:
        _, capture_dir = verify_snapshot(args.repo, args.id, "knowledge", home, target)
        restored = Path(target) / str(live).lstrip("/")
        config = Path(target) / str(Path(capture_dir) / "settings.json" if capture_dir else settings).lstrip("/")
        pin(config)  # Only knowledge rollback requires the old package pin.
        # Fold snapshot WAL into the restored DB before activating a new path.
        with contextlib.closing(sqlite3.connect(restored / "knowledge.db")) as con:
            if con.execute("pragma wal_checkpoint(TRUNCATE)").fetchone()[0]:
                raise ValueError("快照 WAL 无法 checkpoint；拒绝回滚")
            con.execute("pragma journal_mode=DELETE")
        for path in (old, settings_old):
            if os.path.lexists(path):
                raise ValueError("回滚备份目标已占用")
        with uninterrupted():
            try:
                # Re-check adjacent to the swap: the first `quiet()` runs before the Restic
                # verification, which takes long enough for a reader to appear. This check has to
                # come *before* `exclusive_db`, because opening the database then creates the
                # `-shm` quiet() looks for, and a reader that arrives later shares that same file.
                quiet(live, args.force_after_stop)
                with contextlib.closing(exclusive_db(live)):
                    existed = settings.exists()
                    if existed:
                        shutil.copy2(settings, settings_old, follow_symlinks=False)
                        with settings_old.open("rb") as stream:
                            os.fsync(stream.fileno())
                        sync_directory(settings.parent)
                    with journal.open("x", encoding="utf-8") as stream:
                        os.fchmod(stream.fileno(), 0o600)
                        json.dump({"suffix": suffix, "settings_existed": existed}, stream)
                        stream.flush()
                        os.fsync(stream.fileno())
                    sync_directory(journal.parent)
                    os.rename(live, old)
                    sync_directory(live.parent)
                    os.rename(restored, live)
                    sync_directory(live.parent)
                    restore_config(config, settings, target)
                    sync_directory(live.parent)
                    sync_directory(settings.parent)
                    journal.unlink()
                    sync_directory(journal.parent)
            except BaseException:
                if journal.exists():
                    recover_knowledge(home, journal, args.force_after_stop)
                raise
    print("回滚完成；验收后清理：%s %s" % (old, settings_old))


def truncate_isolated(root):
    home = Path.home().resolve()
    root = Path(root).resolve(strict=True)
    if not root.is_relative_to(home / "tmp"):
        raise ValueError("refusing: 不是 ~/tmp 下的隔离库")
    relative = root.relative_to(home / "tmp")
    if not relative.parts or not relative.parts[0].startswith("kb-probe-"):
        raise ValueError("refusing: 不是 ~/tmp/kb-probe-* 隔离库")
    production = (home / ".pi/knowledge").resolve()
    if root == production or production in root.parents:
        raise ValueError("refusing: 解析后落在生产库")
    files = sorted((root / "vectors").glob("*.bin"))
    if not files:
        raise ValueError("no vector file；先建好隔离库再试")
    file = files[0].resolve(strict=True)
    if not file.is_relative_to(root / "vectors") or file == production or production in file.parents:
        raise ValueError("refusing: 向量符号链接出界或落在生产库")
    truncate(file)


def cli(command, argv):
    parser = argparse.ArgumentParser(prog="pi-upgrade-gates.py " + command)
    if command in ("backup", "snapshot", "restore-knowledge"):
        parser.add_argument("--repo", required=True)
        parser.add_argument("--home", default=str(Path.home()))
        if command != "restore-knowledge":
            parser.add_argument("--profile", choices=("general", "knowledge"), required=True)
        if command != "backup":
            parser.add_argument("--id", required=True)
        if command == "snapshot":
            parser.add_argument("--target", required=True)
        if command == "restore-knowledge":
            parser.add_argument("--force-after-stop", action="store_true")
    elif command == "restore-config":
        parser.add_argument("--source", required=True)
        parser.add_argument("--target", required=True)
        parser.add_argument("--boundary")
    elif command == "git-rollback":
        parser.add_argument("--repo", required=True)
        parser.add_argument("--action", choices=("restore", "revert"), required=True)
        parser.add_argument("--selected", required=True)
    args = parser.parse_args(argv)
    if command == "backup":
        backup_gate(args)
    elif command == "snapshot":
        selected, _ = verify_snapshot(args.repo, args.id, args.profile, args.home, args.target)
        print(selected)
    elif command == "restore-knowledge":
        restore_knowledge(args)
    elif command == "restore-config":
        restore_config(args.source, args.target, args.boundary)
    elif command == "git-rollback":
        git_rollback(args.repo, args.action, args.selected)


def main():
    commands = {"summary": summary, "snapshot-metadata": snapshot_metadata_input, "pin": pin,
                "vectors": vectors, "vector-plan": vector_plan, "members": members,
                "capture": capture, "captured": captured, "capture-path": capture_path,
                "knowledge": knowledge, "truncate": truncate, "truncate-isolated": truncate_isolated,
                "archive-check": archive_check, "sync-config": sync_config,
                "nix-check": nix_check, "nix-active": lambda profile, active: nix_check(profile, active),
                "knowledge-production": knowledge_production, "doctor-report": doctor_report}
    modern = {"backup", "snapshot", "restore-config", "git-rollback", "restore-knowledge"}
    if len(sys.argv) < 2 or sys.argv[1] not in set(commands) | modern:
        sys.exit("usage: pi-upgrade-gates.py <command> [args]")
    try:
        if sys.argv[1] in modern:
            cli(sys.argv[1], sys.argv[2:])
        else:
            with uninterrupted():
                commands[sys.argv[1]](*sys.argv[2:])
    except (OSError, ValueError, KeyError, TypeError, IndexError, sqlite3.DatabaseError, subprocess.CalledProcessError) as error:
        sys.exit("闸门失败：%s" % error)


if __name__ == "__main__":
    main()
