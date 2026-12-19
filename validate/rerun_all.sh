#!/usr/bin/env bash
# Every committed run, on one clean commit: the production runs and both summaries
# (rerun.sh), the convergence study, both drag-ceiling tuning sweeps, the other drag law, the
# repeatability pair, and the Gulf grid alone, open and as a closed basin. One headless Chrome
# at a time; stops at the first failure.
set -euo pipefail
cd "$(dirname "$0")"
./rerun.sh
./convergence.sh
./tune.sh
cd ../engine
run() {
  local storm=$1 grid=$2; shift 2
  echo "== $storm $grid $*"
  env "$@" npx tsx scripts/hindcast.ts "$storm" "$grid" | grep -E "steps in|closed basin"
}
for cap in 0.0022 0.0025 0.0028 0.0030; do run helene-2024 bay FORCING=hrrr CD_CAP=$cap TAG=hrrr_cd$cap; done
run helene-2024 bay DRAG_LAW=zijlema2012 TAG=drag_zijlema
run helene-2024 bay TAG=repA
run helene-2024 bay TAG=repB
run helene-2024 shelf
run helene-2024 shelf CLOSED=1 TAG=closed
cd ..
.venv/Scripts/python validate/convergence.py > /dev/null
.venv/Scripts/python validate/score_tuning.py
.venv/Scripts/python validate/score_tuning.py hrrr
echo "BATCH-OK"
