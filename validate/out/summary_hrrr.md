All runs from commit f546014 with settings {"cd_cap": 0.003, "cfl": 0.45, "child": "bay", "chunk_s": 120, "drag_law": "garratt_cap", "forcing": "hrrr", "manning": 0.022, "min_gauge_depth_m": 3, "parent": "shelf", "quant_s": 300, "ramp_s": 43200}

Each cell: model error / error of predicting no surge at all ("no surge").

| Storm | Set | Gauges | Mean abs peak error | Tampa Bay abs peak error | Tampa Bay abs lowest-level error | Mean RMSE |
|---|---|---|---|---|---|---|
| helene-2024 | in-sample | 11 | 0.12 / 1.25 m | 0.02 / 1.81 m | 0.06 / 0.08 m | 0.10 / 0.46 m |
| milton-2024 | not tuned on (seen before) | 11 | 0.07 / 0.26 m | 0.13 / 0.22 m | 0.11 / 0.76 m | 0.09 / 0.21 m |
| ian-2022 | not tuned on (seen before) | 10 | 0.03 / 0.09 m | 0.01 / 0.04 m | 0.35 / 1.85 m | 0.15 / 0.57 m |
| idalia-2023 | not tuned on (seen before) | 10 | 0.11 / 0.88 m | 0.09 / 1.21 m | 0.15 / 0.15 m | 0.11 / 0.30 m |

### helene-2024 (in-sample)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.23 | 0.20 | +3.3 | -0.09 | -0.00 | 0.05 |
| Naples Bay, North | 1.07 | 1.35 | -1.6 | -0.09 | -0.02 | 0.10 |
| Port Manatee | 1.69 | 1.68 | +1.3 | -0.03 | -0.03 | 0.13 |
| St. Petersburg | 1.75 | 1.79 | +0.4 | -0.10 | -0.02 | 0.14 |
| Old Port Tampa | 1.91 | 1.93 | +0.9 | -0.10 | -0.03 | 0.15 |
| East Bay (unresolved, not averaged) | 2.03 | 2.01 | -0.3 | -0.09 | -0.04 | 0.14 |
| Clearwater Beach | 1.91 | 1.89 | +0.3 | -0.09 | -0.02 | 0.13 |
| Cedar Key | 2.82 | 2.33 | -0.2 | -0.10 | -0.01 | 0.19 |
| Apalachicola | 0.96 | 1.05 | -0.1 | -0.05 | -0.00 | 0.10 |
| Panama City | 0.54 | 0.39 | +1.4 | -0.05 | -0.00 | 0.07 |
| Panama City Beach | 0.57 | 0.40 | -1.8 | -0.05 | -0.00 | 0.06 |
| Pensacola | 0.32 | 0.26 | -4.3 | -0.03 | -0.00 | 0.05 |

### milton-2024 (not tuned on (seen before))
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.23 | 0.23 | +1.6 | -0.22 | -0.06 | 0.08 |
| Naples Bay, North | 1.36 | 1.26 | -0.8 | -0.25 | -0.12 | 0.13 |
| Port Manatee | 0.38 | 0.11 | +0.9 | -0.28 | -0.31 | 0.11 |
| St. Petersburg | 0.15 | 0.07 | -22.9 | -0.83 | -0.71 | 0.09 |
| Old Port Tampa | 0.15 | 0.07 | +0.4 | -1.04 | -0.94 | 0.09 |
| East Bay (unresolved, not averaged) | 0.20 | 0.06 | -1.9 | -1.67 | -0.66 | 0.19 |
| Clearwater Beach | 0.19 | 0.13 | -5.8 | -0.90 | -0.70 | 0.11 |
| Cedar Key | 0.17 | 0.04 | +15.6 | -1.46 | -1.22 | 0.16 |
| Apalachicola | 0.08 | 0.09 | -0.3 | -0.48 | -0.54 | 0.07 |
| Panama City | 0.05 | 0.06 | +16.4 | -0.34 | -0.20 | 0.09 |
| Panama City Beach | 0.07 | 0.06 | +20.6 | -0.34 | -0.19 | 0.09 |
| Pensacola | 0.05 | 0.06 | +15.2 | -0.18 | -0.13 | 0.05 |

### ian-2022 (not tuned on (seen before))
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.33 | 0.26 | +11.4 | -0.21 | -0.05 | 0.12 |
| Port Manatee | 0.03 | 0.03 | +20.3 | -1.64 | -1.32 | 0.15 |
| St. Petersburg | 0.04 | 0.03 | +13.3 | -2.06 | -1.72 | 0.18 |
| Old Port Tampa | 0.04 | 0.03 | +4.6 | -2.22 | -1.90 | 0.15 |
| East Bay (unresolved, not averaged) | 0.09 | 0.05 | +20.8 | -2.71 | -0.66 | 0.71 |
| Clearwater Beach | 0.06 | 0.04 | -1.1 | -1.45 | -1.04 | 0.20 |
| Cedar Key | 0.17 | 0.05 | -1.1 | -1.95 | -1.59 | 0.24 |
| Apalachicola | 0.05 | 0.02 | +6.3 | -1.11 | -0.95 | 0.09 |
| Panama City | 0.04 | 0.02 | +10.7 | -0.74 | -0.46 | 0.16 |
| Panama City Beach | 0.06 | 0.02 | +10.6 | -0.68 | -0.42 | 0.14 |
| Pensacola | 0.03 | 0.01 | +6.9 | -0.54 | -0.33 | 0.10 |

### idalia-2023 (not tuned on (seen before))
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.11 | 0.12 | +11.0 | -0.14 | -0.00 | 0.08 |
| Port Manatee | 1.08 | 1.13 | +0.9 | -0.10 | 0.00 | 0.13 |
| St. Petersburg | 1.13 | 1.23 | +0.0 | -0.13 | -0.00 | 0.14 |
| Old Port Tampa | 1.30 | 1.36 | -0.2 | -0.12 | 0.00 | 0.15 |
| East Bay (unresolved, not averaged) | 1.42 | 1.43 | -0.5 | -0.15 | 0.00 | 0.16 |
| Clearwater Beach | 1.30 | 1.45 | +0.2 | -0.24 | -0.00 | 0.16 |
| Cedar Key | 2.41 | 2.01 | -0.6 | -0.22 | 0.00 | 0.15 |
| Apalachicola | 0.49 | 0.62 | -1.6 | -0.04 | 0.00 | 0.09 |
| Panama City | 0.36 | 0.28 | +1.5 | -0.03 | -0.00 | 0.05 |
| Panama City Beach | 0.38 | 0.28 | +1.5 | -0.09 | 0.00 | 0.06 |
| Pensacola | 0.22 | 0.22 | -5.5 | -0.07 | -0.00 | 0.05 |

Not averaged: East Bay: moves 0.40 m (Helene peak) and 0.28 m (Ian low) between 150 m and 100 m bay grids; its port channel is not resolved
