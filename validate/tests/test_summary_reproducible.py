"""The committed proof tables must be exactly what the committed runs produce: a stale
summary, or a run file that does not match it, fails here."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

from validate.gauges import RAW, load_gauges, pack
from validate.summary import FINAL, STORMS

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "validate" / "out"


@pytest.mark.parametrize("mode,table", [("", "summary.md"), ("hrrr", "summary_hrrr.md"),
                                        ("final", "summary_final.md"), ("final hrrr", "summary_final_hrrr.md")])
def test_summary_matches_the_runs_it_was_built_from(mode, table):
    if not (OUT / table).exists():
        pytest.skip("no summary yet")
    args = [sys.executable, str(ROOT / "validate" / "summary.py")] + mode.split() + ["--check"]
    fresh = subprocess.run(args, capture_output=True, text=True, cwd=ROOT, check=True).stdout
    stored = (OUT / table).read_text(encoding="utf-8")
    assert fresh.replace("\r\n", "\n").strip() == stored.replace("\r\n", "\n").strip(), \
        f"{table} is stale: rebuild it with python validate/summary.py {mode}"


@pytest.mark.parametrize("mode", ["", "_hrrr", "_final", "_final_hrrr"])
def test_the_table_shows_where_the_model_beats_no_surge(mode):
    """The comparison the README quotes. Milton's and Ian's peaks were tiny, so a small
    error there is no evidence of skill; over the whole record the model wins everywhere."""
    storms = json.loads((OUT / f"summary{mode}.json").read_text())["storms"]
    for d in storms.values():
        assert d["averages"]["mean_rmse"] < d["averages"]["no_surge"]["mean_rmse"]


@pytest.mark.parametrize("storm", [*STORMS, *FINAL])
def test_the_packed_gauges_are_the_downloaded_ones(storm):
    if not (RAW / f"{storm}.json").exists():
        pytest.skip("needs the full NOAA download (data/gauges.py)")
    assert load_gauges(storm) == {g["id"]: g for g in pack(storm)["stations"]}
