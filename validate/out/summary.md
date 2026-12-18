All runs from commit 692a2be with settings {"cd_cap": 0.002, "cfl": 0.45, "child": "bay", "chunk_s": 120, "manning": 0.022, "min_gauge_depth_m": 3, "parent": "shelf", "quant_s": 300, "ramp_s": 43200}

| Storm | Set | Gauges | Mean abs peak error | Tampa Bay abs peak error | Tampa Bay abs lowest-level error | Mean RMSE |
|---|---|---|---|---|---|---|
| helene-2024 | in-sample | 11 | 0.08 m | 0.03 m | 0.05 m | 0.13 m |
| milton-2024 | held out | 11 | 0.12 m | 0.21 m | 0.41 m | 0.18 m |
| ian-2022 | held out | 10 | 0.05 m | 0.03 m | 0.46 m | 0.22 m |
| idalia-2023 | held out | 10 | 0.13 m | 0.10 m | 0.13 m | 0.10 m |

### helene-2024 (in-sample)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.23 | 0.17 | +0.4 | -0.09 | -0.00 | 0.05 |
| Naples Bay, North | 1.07 | 1.12 | -2.7 | -0.09 | -0.06 | 0.13 |
| Port Manatee | 1.69 | 1.59 | +0.4 | -0.03 | -0.11 | 0.17 |
| St. Petersburg | 1.75 | 1.72 | -0.5 | -0.10 | -0.05 | 0.12 |
| Old Port Tampa | 1.91 | 1.91 | +0.2 | -0.10 | -0.09 | 0.12 |
| East Bay (unresolved, not averaged) | 2.03 | 2.13 | -0.3 | -0.09 | -0.15 | 0.14 |
| Clearwater Beach | 1.91 | 1.90 | -0.9 | -0.09 | -0.15 | 0.17 |
| Cedar Key | 2.82 | 2.92 | -0.7 | -0.10 | -0.20 | 0.19 |
| Apalachicola | 0.96 | 1.31 | -1.0 | -0.05 | 0.00 | 0.20 |
| Panama City | 0.54 | 0.43 | -1.3 | -0.05 | -0.00 | 0.10 |
| Panama City Beach | 0.57 | 0.48 | -1.7 | -0.05 | -0.00 | 0.09 |
| Pensacola | 0.32 | 0.32 | -3.8 | -0.03 | -0.00 | 0.07 |

### milton-2024 (held out)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.23 | 0.15 | +0.8 | -0.22 | -0.03 | 0.08 |
| Naples Bay, North | 1.36 | 1.29 | -1.3 | -0.25 | -0.00 | 0.17 |
| Port Manatee | 0.38 | 0.73 | +0.3 | -0.28 | -0.50 | 0.22 |
| St. Petersburg | 0.15 | 0.23 | +8.4 | -0.83 | -0.45 | 0.23 |
| Old Port Tampa | 0.15 | 0.15 | -6.9 | -1.04 | -0.64 | 0.25 |
| East Bay (unresolved, not averaged) | 0.20 | 0.37 | +30.4 | -1.67 | -0.66 | 0.27 |
| Clearwater Beach | 0.19 | 0.58 | +11.2 | -0.90 | -0.25 | 0.25 |
| Cedar Key | 0.17 | 0.17 | -6.6 | -1.46 | -1.26 | 0.23 |
| Apalachicola | 0.08 | 0.20 | -1.0 | -0.48 | -0.39 | 0.19 |
| Panama City | 0.05 | 0.13 | +12.3 | -0.34 | -0.11 | 0.14 |
| Panama City Beach | 0.07 | 0.13 | +22.6 | -0.34 | -0.10 | 0.15 |
| Pensacola | 0.05 | 0.12 | +17.1 | -0.18 | -0.09 | 0.09 |

### ian-2022 (held out)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.33 | 0.16 | -0.7 | -0.21 | -0.01 | 0.12 |
| Port Manatee | 0.03 | 0.02 | +72.3 | -1.64 | -1.25 | 0.24 |
| St. Petersburg | 0.04 | 0.00 | +6.4 | -2.06 | -1.49 | 0.27 |
| Old Port Tampa | 0.04 | 0.00 | -8.0 | -2.22 | -1.77 | 0.21 |
| East Bay (unresolved, not averaged) | 0.09 | 0.00 | -3.6 | -2.71 | -0.66 | 0.71 |
| Clearwater Beach | 0.06 | 0.02 | -11.1 | -1.45 | -1.02 | 0.25 |
| Cedar Key | 0.17 | 0.02 | -0.5 | -1.95 | -1.36 | 0.32 |
| Apalachicola | 0.05 | 0.07 | +20.3 | -1.11 | -0.87 | 0.19 |
| Panama City | 0.04 | 0.05 | +13.7 | -0.74 | -0.39 | 0.23 |
| Panama City Beach | 0.06 | 0.06 | +13.4 | -0.68 | -0.34 | 0.21 |
| Pensacola | 0.03 | 0.06 | +7.9 | -0.54 | -0.28 | 0.16 |

### idalia-2023 (held out)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.11 | 0.14 | +8.3 | -0.14 | -0.00 | 0.10 |
| Port Manatee | 1.08 | 1.00 | +0.5 | -0.10 | -0.02 | 0.06 |
| St. Petersburg | 1.13 | 1.11 | -0.8 | -0.13 | -0.01 | 0.10 |
| Old Port Tampa | 1.30 | 1.26 | -1.4 | -0.12 | -0.02 | 0.13 |
| East Bay (unresolved, not averaged) | 1.42 | 1.39 | -1.0 | -0.15 | -0.04 | 0.15 |
| Clearwater Beach | 1.30 | 1.06 | +0.1 | -0.24 | -0.04 | 0.11 |
| Cedar Key | 2.41 | 1.75 | -0.6 | -0.22 | -0.01 | 0.23 |
| Apalachicola | 0.49 | 0.66 | -1.2 | -0.04 | 0.00 | 0.10 |
| Panama City | 0.36 | 0.34 | +0.2 | -0.03 | -0.00 | 0.06 |
| Panama City Beach | 0.38 | 0.35 | +2.1 | -0.09 | -0.00 | 0.07 |
| Pensacola | 0.22 | 0.19 | -0.2 | -0.07 | -0.00 | 0.07 |

Not averaged: East Bay: moves 0.40 m (Helene peak) and 0.28 m (Ian low) between 150 m and 100 m bay grids; its port channel is not resolved
