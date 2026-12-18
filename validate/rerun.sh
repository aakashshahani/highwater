#!/usr/bin/env bash
# Re-run every validated hindcast (4 storms, parametric and HRRR winds) from a clean tree, one
# headless Chrome at a time, stopping at the first failure; then rebuild both summaries.
set -euo pipefail
cd "$(dirname "$0")/../engine"
if [ -n "$(git status --porcelain -- ../engine/src ../engine/scripts ../ref ../data/*.py ../validate/*.py)" ]; then
  echo "source tree is dirty: commit first (runs are stamped)"; exit 1
fi
for forcing in parametric hrrr; do
  for storm in helene-2024 milton-2024 ian-2022 idalia-2023; do
    echo "== $storm ($forcing)"
    if [ "$forcing" = hrrr ]; then FORCING=hrrr TAG=hrrr npx tsx scripts/hindcast.ts "$storm" bay | grep -E "steps in"
    else npx tsx scripts/hindcast.ts "$storm" bay | grep -E "steps in"; fi
  done
done
cd ..
.venv/Scripts/python validate/summary.py > validate/out/summary.md
.venv/Scripts/python validate/summary.py hrrr > validate/out/summary_hrrr.md
echo "rerun finished"
