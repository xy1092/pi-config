#!/usr/bin/env python3
"""Upgrade gates and isolated settings capture used by documented backup/restore commands."""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import struct
import sys
import uuid


def summary():
    ids = [row.get("snapshot_id") for row in map(json.loads, filter(str.strip, sys.stdin))
           if row.get("message_type") == "summary"]
    if len(ids) != 1 or not isinstance(ids[0], str) or not re.fullmatch(r"[0-9a-f]{8,64}", ids[0]):
        sys.exit("backup 没有唯一的 snapshot_id")
    print(ids[0])


def snapshot(host, tag, selected, *paths):
    if not re.fullmatch(r"[0-9a-f]{8,64}", selected):
        sys.exit("快照 ID 必须是保存的十六进制 ID，不能用 latest/标签")
    rows = json.load(sys.stdin)
    if len(rows) != 1:
        sys.exit("本次成功 ID 必须唯一")
    row = rows[0]
    if not row["id"].startswith(selected):
        sys.exit("快照 ID 不符")
    if row["hostname"] != host or sorted(row["paths"]) != sorted(paths):
        sys.exit("快照 host/paths 不符")
    if tag not in row.get("tags", []):
        sys.exit("快照标签不符")
    print(row["id"])


def pin(file):
    if Path(file).is_symlink() or not Path(file).is_file():
        sys.exit("settings.json 必须是快照内的常规文件，不能是符号链接")
    data = json.loads(Path(file).read_text(encoding="utf-8"))
    packages = data.get("packages") if isinstance(data, dict) else None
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
    # Exclusive creation in a fresh private directory; the saved copy is never a link.
    with (dest / "settings.json").open("xb") as stream:
        stream.write(content)
    record = {"source": file, "link_target": link,
              "sha256": hashlib.sha256(content).hexdigest()}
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
    if hashlib.sha256((dest / "settings.json").read_bytes()).hexdigest() != record["sha256"]:
        sys.exit("快照 settings.json SHA256 不符")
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


def open_db(root):
    # The backup instructions require all Pi processes to exit first (no live WAL).
    return sqlite3.connect((Path(root) / "knowledge.db").resolve().as_uri() + "?mode=ro&immutable=1", uri=True)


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


def main():
    commands = {"summary": summary, "snapshot": snapshot, "pin": pin,
                "vectors": vectors, "vector-plan": vector_plan, "members": members,
                "capture": capture, "captured": captured, "capture-path": capture_path,
                "knowledge": knowledge, "truncate": truncate}
    if len(sys.argv) < 2 or sys.argv[1] not in commands:
        sys.exit("usage: pi-upgrade-gates.py <command> [args]")
    try:
        commands[sys.argv[1]](*sys.argv[2:])
    except (OSError, ValueError, KeyError, TypeError, sqlite3.DatabaseError) as error:
        sys.exit("闸门失败：%s" % error)


if __name__ == "__main__":
    main()
