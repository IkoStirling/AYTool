import os
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

if len(sys.argv) > 2 and sys.argv[2]:
    os.environ["PATH"] = sys.argv[2] + os.pathsep + os.environ.get("PATH", "")

with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    # A Windows drive path also exercises the delimiter on non-Windows hosts.
    resource = "D:/assets/hero.aymesh"
    output = root / "catalog.db"
    subprocess.run([sys.argv[1], "-a", resource + ":Mesh", output], check=True)
    db = sqlite3.connect(output)
    try:
        assert db.execute("SELECT path, type FROM resources").fetchall() == [(resource, "Mesh")]
    finally:
        db.close()
    missing_output = root / "missing.db"
    result = subprocess.run([sys.argv[1], "-s", root / "missing", missing_output])
    assert result.returncode != 0 and not missing_output.exists()
