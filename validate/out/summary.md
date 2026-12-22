All runs from commit f546014 with settings {"cd_cap": 0.002, "cfl": 0.45, "child": "bay", "chunk_s": 120, "drag_law": "garratt_cap", "forcing": "parametric", "manning": 0.022, "min_gauge_depth_m": 3, "parent": "shelf", "quant_s": 300, "ramp_s": 43200}

Each cell: model error / error of predicting no surge at all ("no surge").

| Storm | Set | Gauges | Mean abs peak error | Tampa Bay abs peak error | Tampa Bay abs lowest-level error | Mean RMSE |
|---|---|---|---|---|---|---|
| helene-2024 | in-sample | 11 | 0.09 / 1.25 m | 0.03 / 1.81 m | 0.04 / 0.08 m | 0.13 / 0.46 m |
| milton-2024 | held out | 11 | 0.12 / 0.26 m | 0.22 / 0.22 m | 0.41 / 0.76 m | 0.18 / 0.21 m |
| ian-2022 | held out | 10 | 0.05 / 0.09 m | 0.03 / 0.04 m | 0.47 / 1.85 m | 0.23 / 0.57 m |
| idalia-2023 | held out | 10 | 0.13 / 0.88 m | 0.09 / 1.21 m | 0.12 / 0.15 m | 0.10 / 0.30 m |

### helene-2024 (in-sample)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.23 | 0.19 | +0.6 | -0.09 | -0.00 | 0.06 |
| Naples Bay, North | 1.07 | 1.11 | -2.7 | -0.09 | -0.06 | 0.12 |
| Port Manatee | 1.69 | 1.59 | +0.4 | -0.03 | -0.11 | 0.18 |
| St. Petersburg | 1.75 | 1.72 | -0.4 | -0.10 | -0.06 | 0.13 |
| Old Port Tampa | 1.91 | 1.91 | +0.3 | -0.10 | -0.09 | 0.13 |
| East Bay (unresolved, not averaged) | 2.03 | 2.13 | -0.2 | -0.09 | -0.16 | 0.15 |
| Clearwater Beach | 1.91 | 1.90 | -0.8 | -0.09 | -0.07 | 0.17 |
| Cedar Key | 2.82 | 2.91 | -0.7 | -0.10 | -0.14 | 0.18 |
| Apalachicola | 0.96 | 1.33 | -1.0 | -0.05 | 0.00 | 0.19 |
| Panama City | 0.54 | 0.43 | -1.2 | -0.05 | -0.00 | 0.10 |
| Panama City Beach | 0.57 | 0.48 | -1.6 | -0.05 | -0.00 | 0.09 |
| Pensacola | 0.32 | 0.38 | -3.8 | -0.03 | -0.00 | 0.07 |

### milton-2024 (held out)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.23 | 0.16 | +1.1 | -0.22 | -0.01 | 0.09 |
| Naples Bay, North | 1.36 | 1.30 | -1.2 | -0.25 | -0.00 | 0.16 |
| Port Manatee | 0.38 | 0.73 | +0.3 | -0.28 | -0.51 | 0.23 |
| St. Petersburg | 0.15 | 0.26 | +8.5 | -0.83 | -0.46 | 0.24 |
| Old Port Tampa | 0.15 | 0.15 | -5.9 | -1.04 | -0.65 | 0.25 |
| East Bay (unresolved, not averaged) | 0.20 | 0.39 | +30.4 | -1.67 | -0.66 | 0.27 |
| Clearwater Beach | 0.19 | 0.61 | +11.2 | -0.90 | -0.24 | 0.26 |
| Cedar Key | 0.17 | 0.16 | -5.6 | -1.46 | -1.23 | 0.23 |
| Apalachicola | 0.08 | 0.19 | -1.1 | -0.48 | -0.37 | 0.19 |
| Panama City | 0.05 | 0.12 | +12.8 | -0.34 | -0.11 | 0.14 |
| Panama City Beach | 0.07 | 0.12 | +17.7 | -0.34 | -0.10 | 0.15 |
| Pensacola | 0.05 | 0.12 | +17.1 | -0.18 | -0.08 | 0.09 |

### ian-2022 (held out)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.33 | 0.18 | +10.6 | -0.21 | -0.00 | 0.13 |
| Port Manatee | 0.03 | 0.04 | +72.3 | -1.64 | -1.25 | 0.24 |
| St. Petersburg | 0.04 | 0.01 | +6.8 | -2.06 | -1.48 | 0.28 |
| Old Port Tampa | 0.04 | 0.00 | -8.0 | -2.22 | -1.76 | 0.22 |
| East Bay (unresolved, not averaged) | 0.09 | 0.00 | -3.6 | -2.71 | -0.66 | 0.71 |
| Clearwater Beach | 0.06 | 0.03 | -11.1 | -1.45 | -1.00 | 0.26 |
| Cedar Key | 0.17 | 0.02 | -0.4 | -1.95 | -1.33 | 0.33 |
| Apalachicola | 0.05 | 0.07 | +11.0 | -1.11 | -0.86 | 0.19 |
| Panama City | 0.04 | 0.05 | +13.9 | -0.74 | -0.38 | 0.24 |
| Panama City Beach | 0.06 | 0.06 | +13.5 | -0.68 | -0.33 | 0.21 |
| Pensacola | 0.03 | 0.07 | +8.1 | -0.54 | -0.27 | 0.17 |

### idalia-2023 (held out)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.11 | 0.15 | +8.6 | -0.14 | -0.00 | 0.11 |
| Port Manatee | 1.08 | 1.01 | +0.6 | -0.10 | -0.02 | 0.07 |
| St. Petersburg | 1.13 | 1.11 | -0.7 | -0.13 | -0.01 | 0.10 |
| Old Port Tampa | 1.30 | 1.27 | -1.2 | -0.12 | -0.03 | 0.13 |
| East Bay (unresolved, not averaged) | 1.42 | 1.40 | -0.8 | -0.15 | -0.05 | 0.15 |
| Clearwater Beach | 1.30 | 1.07 | +0.1 | -0.24 | -0.03 | 0.11 |
| Cedar Key | 2.41 | 1.77 | -0.6 | -0.22 | -0.01 | 0.22 |
| Apalachicola | 0.49 | 0.67 | -1.4 | -0.04 | 0.00 | 0.10 |
| Panama City | 0.36 | 0.33 | +0.3 | -0.03 | -0.00 | 0.05 |
| Panama City Beach | 0.38 | 0.34 | +2.1 | -0.09 | -0.00 | 0.06 |
| Pensacola | 0.22 | 0.19 | -4.3 | -0.07 | -0.00 | 0.06 |

Not averaged: East Bay: moves 0.40 m (Helene peak) and 0.28 m (Ian low) between 150 m and 100 m bay grids; its port channel is not resolved
