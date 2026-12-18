#!/usr/bin/env bash
# Convergence study: each variant changes one thing from the production settings.
# Helene (surge) and Ian (the bay draining). One headless Chrome at a time.
cd "$(dirname "$0")/../engine"
run() { echo "== $1 $2"; env $3 TAG=$2 timeout 3000 npx tsx scripts/hindcast.ts $1 ${4:-bay} 2>&1 | grep -E "steps in|rror|unhealthy"; }
for s in helene-2024 ian-2022; do
  run $s conv_quant60 "QUANT=60"
  run $s conv_cfl030 "CFL=0.30"
  run $s conv_bay100 "X=1" bay100
  run $s conv_shelffine "PARENT=shelf_fine"
done
echo "convergence finished"
