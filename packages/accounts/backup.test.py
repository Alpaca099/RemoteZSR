from contextlib import closing
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("backup", Path(__file__).with_name("backup.py"))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class BackupTests(unittest.TestCase):
    def test_snapshot_restore_retention_and_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            db, snapshots = root / "accounts.sqlite", root / "snapshots"
            with closing(sqlite3.connect(db)) as connection:
                for table in ("users", "wx_sessions", "bound_devices", "invites"):
                    connection.execute("CREATE TABLE " + table + "(id INTEGER)")
                connection.execute("INSERT INTO users VALUES(42)")
                connection.commit()
            first = backup.run(db, snapshots, 2)
            self.assertTrue(first["restoreVerified"])
            with closing(sqlite3.connect(next(snapshots.glob("accounts-*.sqlite")))) as restored:
                self.assertEqual(restored.execute("SELECT id FROM users").fetchall(), [(42,)])
            backup.run(db, snapshots, 2)
            backup.run(db, snapshots, 2)
            self.assertEqual(len(list(snapshots.glob("accounts-*.sqlite"))), 2)
            db.write_bytes(b"broken sqlite")
            with self.assertRaises(sqlite3.DatabaseError):
                backup.run(db, snapshots, 2)
            status = json.loads((root / "backup-status.json").read_text())
            self.assertEqual(status["status"], "error")
            self.assertGreater(status["lastSuccessAt"], 0)
            self.assertEqual(len(list(snapshots.glob("accounts-*.sqlite"))), 2)


if __name__ == "__main__":
    unittest.main()
