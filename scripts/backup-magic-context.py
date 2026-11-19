#!/usr/bin/env python3
"""Online SQLite backup, verified before publication; keep the latest 7 archives."""
import gzip
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
from datetime import datetime, timezone


def backup(source: Path, destination: Path) -> Path:
    os.umask(0o077)
    destination.mkdir(parents=True, exist_ok=True, mode=0o700)
    name = datetime.now(timezone.utc).strftime('context-%Y%m%dT%H%M%S%fZ.db.gz')
    output = destination / name
    with tempfile.TemporaryDirectory(prefix='.backup-', dir=destination) as scratch:
        database = Path(scratch) / 'context.db'
        src = sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True, timeout=30)
        dst = sqlite3.connect(database)
        try:
            src.backup(dst, pages=256, sleep=0.05)
            result = dst.execute('PRAGMA quick_check').fetchall()
            if result != [('ok',)]:
                raise RuntimeError(f'Backup integrity check failed: {result}')
        finally:
            dst.close()
            src.close()
        archive = Path(scratch) / name
        with database.open('rb') as inp, gzip.open(archive, 'wb', compresslevel=3) as out:
            shutil.copyfileobj(inp, out)
        # Verify compressed bytes by reading the complete archive before publishing.
        with gzip.open(archive, 'rb') as inp:
            while inp.read(1024 * 1024):
                pass
        archive.replace(output)
    for old in sorted(destination.glob('context-*.db.gz'), reverse=True)[7:]:
        old.unlink()
    return output


if __name__ == '__main__':
    root = Path.home() / '.pi/agent'
    print(backup(root / 'magic-context-storage/context.db', root / 'backups/magic-context-daily'))
