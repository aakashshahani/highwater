"""The committed proof tables must be exactly what the committed runs produce: a stale
summary, or a run file that does not match it, fails here."""
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "validate" / "out"


@pytest.mark.parametrize("mode,table", [("", "summary.md"), ("hrrr", "summary_hrrr.md")])
def test_summary_matches_the_runs_it_was_built_from(mode, table):
    if not (OUT / table).exists():
        pytest.skip("no summary yet")
    args = [sys.executable, str(ROOT / "validate" / "summary.py")] + ([mode] if mode else [])
    fresh = subprocess.run(args, capture_output=True, text=True, cwd=ROOT, check=True).stdout
    stored = (OUT / table).read_text(encoding="utf-8")
    assert fresh.replace("\r\n", "\n").strip() == stored.replace("\r\n", "\n").strip(), \
        f"{table} is stale: rebuild it with python validate/summary.py {mode}"
