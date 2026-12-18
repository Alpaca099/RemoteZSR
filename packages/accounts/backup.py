#!/usr/bin/env python3
"""Online SQLite snapshots with independent restore verification and bounded retention."""
from contextlib import closing
import argparse
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import time


def timestamp():
    return int(time.time() * 1000)


def write_status(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value), encoding="utf-8")
    os.chmod(temp, 0o600)
    os.replace(temp, path)


def verify(connection):
    if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise RuntimeError("integrity check failed")
    if connection.execute("PRAGMA foreign_key_check").fetchone():
        raise RuntimeError("foreign key check failed")
    for table in ("users", "wx_sessions", "bound_devices", "invites"):
        connection.execute('SELECT count(*) FROM "' + table + '"').fetchone()


def run(database, destination, retain=14):
    database, destination = Path(database), Path(destination)
    status_path = database.parent / "backup-status.json"
    previous = {}
    if status_path.exists():
        previous = json.loads(status_path.read_text(encoding="utf-8"))
    attempt = timestamp()
    temporary = None
    try:
        if not database.is_file():
            raise RuntimeError("database missing")
        destination.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(destination, 0o700)
        fd, name = tempfile.mkstemp(prefix=".snapshot-", suffix=".sqlite", dir=destination)
        os.close(fd)
        temporary = Path(name)
        with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True, timeout=30)) as source:
            with closing(sqlite3.connect(temporary)) as snapshot:
                source.backup(snapshot, pages=256, sleep=0.1)
                verify(snapshot)
        # Restore into a separate file, then inspect it as a database.
        with tempfile.TemporaryDirectory(prefix=".restore-", dir=destination) as folder:
            restored = Path(folder) / "restored.sqlite"
            shutil.copyfile(temporary, restored)
            with closing(sqlite3.connect(restored)) as connection:
                verify(connection)
        final = destination / ("accounts-" + str(time.time_ns()) + ".sqlite")
        os.chmod(temporary, 0o600)
        os.replace(temporary, final)
        snapshots = sorted(destination.glob("accounts-*.sqlite"), key=lambda p: p.name, reverse=True)
        for old in snapshots[retain:]:
            old.unlink()
        result = dict(status="ok", lastAttemptAt=attempt, lastSuccessAt=timestamp(),
                      verifiedAt=timestamp(), restoreVerified=True, bytes=final.stat().st_size,
                      retained=min(len(snapshots), retain))
        write_status(status_path, result)
        return result
    except Exception:
        if temporary and temporary.exists():
            temporary.unlink()
        write_status(status_path, dict(previous, status="error", lastAttemptAt=attempt))
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("database")
    parser.add_argument("destination")
    parser.add_argument("--retain", type=int, default=14)
    args = parser.parse_args()
    if not 1 <= args.retain <= 365:
        parser.error("retain must be between 1 and 365")
    result = run(args.database, args.destination, args.retain)
    print(json.dumps(result))
