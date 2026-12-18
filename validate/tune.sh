#!/usr/bin/env bash
# Helene-only tuning sweep of the drag coefficient's ceiling (one headless Chrome at a time).
cd "$(dirname "$0")/../engine"
for cap in 0.0018 0.0020 0.0022 0.0025 0.0028; do
  echo "== cd_cap $cap"
  CD_CAP=$cap TAG=cd$cap npx tsx scripts/hindcast.ts helene-2024 bay 2>&1 | grep -E "steps in"
done
echo "sweep finished"
