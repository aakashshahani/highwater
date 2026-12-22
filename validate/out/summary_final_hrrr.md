All runs from commit d63b838 with settings {"cd_cap": 0.003, "cfl": 0.45, "child": "bay", "chunk_s": 120, "drag_law": "garratt_cap", "forcing": "hrrr", "manning": 0.022, "min_gauge_depth_m": 3, "parent": "shelf", "quant_s": 300, "ramp_s": 43200}

Each cell: model error / error of predicting no surge at all ("no surge").

| Storm | Set | Gauges | Mean abs peak error | Tampa Bay abs peak error | Tampa Bay abs lowest-level error | Mean RMSE |
|---|---|---|---|---|---|---|
| irma-2017 | final test, run once | 10 | 0.29 / 0.44 m | 0.41 / 0.59 m | 0.13 / 1.39 m | 0.17 / 0.47 m |
| michael-2018 | final test, run once | 10 | 0.21 / 0.82 m | 0.14 / 0.54 m | 0.04 / 0.10 m | 0.12 / 0.30 m |
| eta-2020 | final test, run once | 10 | 0.18 / 0.51 m | 0.18 / 0.76 m | 0.08 / 0.14 m | 0.12 / 0.22 m |
| debby-2024 | final test, run once | 11 | 0.16 / 0.74 m | 0.15 / 0.99 m | 0.05 / 0.10 m | 0.09 / 0.30 m |

### irma-2017 (final test, run once)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.95 | 0.45 | -0.7 | -0.05 | -0.00 | 0.18 |
| Port Manatee | 0.61 | 0.20 | +2.7 | -1.17 | -1.04 | 0.21 |
| St. Petersburg | 0.62 | 0.18 | +1.4 | -1.56 | -1.42 | 0.20 |
| Old Port Tampa | 0.71 | 0.22 | +1.9 | -1.63 | -1.56 | 0.22 |
| Clearwater Beach | 0.42 | 0.10 | -1.0 | -1.19 | -0.99 | 0.16 |
| Cedar Key | 0.74 | 0.29 | +0.3 | -2.78 | -2.26 | 0.35 |
| Apalachicola | 0.03 | 0.00 | -5.9 | -1.12 | -1.41 | 0.12 |
| Panama City | 0.07 | 0.00 | -29.9 | -0.66 | -0.44 | 0.11 |
| Panama City Beach | 0.11 | 0.00 | -29.0 | -0.65 | -0.41 | 0.11 |
| Pensacola | 0.14 | 0.00 | -30.1 | -0.48 | -0.32 | 0.07 |

### michael-2018 (final test, run once)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.08 | 0.05 | +4.5 | -0.15 | -0.02 | 0.09 |
| Port Manatee | 0.46 | 0.35 | +13.7 | -0.11 | -0.08 | 0.10 |
| St. Petersburg | 0.46 | 0.38 | +10.7 | -0.10 | -0.07 | 0.09 |
| Old Port Tampa | 0.48 | 0.40 | +1.5 | -0.07 | -0.08 | 0.11 |
| Clearwater Beach | 0.75 | 0.47 | +17.5 | -0.13 | -0.06 | 0.11 |
| Cedar Key | 1.02 | 0.80 | +6.0 | -0.12 | -0.12 | 0.16 |
| Apalachicola | 2.16 | 1.95 | +0.0 | -0.07 | -0.05 | 0.16 |
| Panama City | 1.35 | 0.74 | +2.2 | -0.05 | -0.02 | 0.13 |
| Panama City Beach | 0.95 | 0.63 | +0.5 | -0.12 | -0.02 | 0.16 |
| Pensacola | 0.47 | 0.32 | +4.8 | -0.14 | -0.01 | 0.09 |

### eta-2020 (final test, run once)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.05 | 0.11 | +1.8 | -0.24 | -0.03 | 0.14 |
| Port Manatee | 0.67 | 0.54 | +0.8 | -0.13 | -0.06 | 0.08 |
| St. Petersburg | 0.82 | 0.61 | +0.6 | -0.11 | -0.06 | 0.10 |
| Old Port Tampa | 0.95 | 0.68 | +0.3 | -0.10 | -0.07 | 0.12 |
| East Bay (unresolved, not averaged) | 1.05 | 0.69 | -2.0 | -0.07 | -0.08 | 0.15 |
| Clearwater Beach | 0.60 | 0.48 | +0.6 | -0.24 | -0.08 | 0.09 |
| Cedar Key | 0.58 | 0.48 | +2.6 | -0.34 | -0.14 | 0.12 |
| Apalachicola | 0.54 | 0.22 | +0.8 | -0.08 | -0.14 | 0.20 |
| Panama City | 0.36 | 0.13 | +3.8 | -0.09 | -0.11 | 0.14 |
| Panama City Beach | 0.32 | 0.13 | +5.8 | -0.13 | -0.11 | 0.10 |
| Pensacola | 0.26 | 0.10 | -5.2 | -0.06 | -0.08 | 0.10 |

### debby-2024 (final test, run once)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.09 | 0.07 | +6.4 | -0.18 | -0.05 | 0.07 |
| Naples Bay, North | 0.85 | 0.53 | -1.1 | -0.10 | -0.11 | 0.14 |
| Port Manatee | 0.90 | 0.76 | +4.8 | -0.09 | -0.07 | 0.10 |
| St. Petersburg | 1.04 | 0.87 | +1.4 | -0.05 | -0.05 | 0.10 |
| Old Port Tampa | 1.18 | 0.99 | +3.3 | -0.08 | -0.05 | 0.10 |
| East Bay (unresolved, not averaged) | 1.18 | 1.05 | -0.2 | -0.15 | -0.10 | 0.11 |
| Clearwater Beach | 0.86 | 0.77 | +3.2 | -0.19 | -0.06 | 0.08 |
| Cedar Key | 1.75 | 1.57 | +0.5 | -0.07 | -0.05 | 0.10 |
| Apalachicola | 0.50 | 0.38 | +0.2 | -0.28 | -0.18 | 0.07 |
| Panama City | 0.26 | 0.14 | -1.1 | -0.10 | -0.09 | 0.06 |
| Panama City Beach | 0.39 | 0.15 | -7.2 | -0.11 | -0.08 | 0.08 |
| Pensacola | 0.30 | 0.14 | -2.5 | -0.05 | -0.06 | 0.10 |

Not averaged: East Bay: moves 0.40 m (Helene peak) and 0.28 m (Ian low) between 150 m and 100 m bay grids; its port channel is not resolved
