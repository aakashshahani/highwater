#!/usr/bin/env bash
# The final test (validate/LOCKED_TEST_SET.md): five storms the model has never seen, each run
# once with the track's winds and once with HRRR's. Refuses to run a storm that has a result.
set -euo pipefail
cd "$(dirname "$0")/.."
PY=.venv/Scripts/python
if [ -n "$(git status --porcelain -- engine/src engine/scripts engine/test ref 'data/*.py' data/final_test.json 'validate/*.py')" ]; then
  echo "source tree is dirty: commit first (runs are stamped)"; exit 1
fi
STORMS=$($PY -c "import json; print(*json.load(open('data/final_test.json')))" | tr -d '\r')
for storm in $STORMS; do
  if ls validate/out/hindcast_gpu_${storm}_* >/dev/null 2>&1; then echo "$storm has been run: it is run once"; exit 1; fi
done
cd engine
# control: today's code must still give the committed Helene run, number for number
TAG=final_control npx tsx scripts/hindcast.ts helene-2024 bay | grep "steps in"
../$PY - <<'PYEOF'
import json
a, b = (json.load(open(f"../validate/out/hindcast_gpu_helene-2024_bay{t}.json")) for t in ("", "_final_control"))
assert a["steps"] == b["steps"] and a["series"] == b["series"] and a["etaMax"] == b["etaMax"], "Helene changed: stop"
print("control: Helene is identical to the committed run")
PYEOF
for storm in $STORMS; do
  echo "== $storm"
  npx tsx scripts/hindcast.ts "$storm" bay | grep "steps in"
  if [ "$storm" = hermine-2016 ]; then echo "no HRRR run: NOAA's archive lacks many of its hours"; continue; fi
  FORCING=hrrr TAG=hrrr npx tsx scripts/hindcast.ts "$storm" bay | grep "steps in"
done
cd ..
$PY validate/gauges.py final
$PY validate/summary.py final > validate/out/summary_final.md
$PY validate/summary.py final hrrr > validate/out/summary_final_hrrr.md
echo "final test done"
