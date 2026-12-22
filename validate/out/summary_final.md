All runs from commit d63b838 with settings {"cd_cap": 0.002, "cfl": 0.45, "child": "bay", "chunk_s": 120, "drag_law": "garratt_cap", "forcing": "parametric", "manning": 0.022, "min_gauge_depth_m": 3, "parent": "shelf", "quant_s": 300, "ramp_s": 43200}

Each cell: model error / error of predicting no surge at all ("no surge").

| Storm | Set | Gauges | Mean abs peak error | Tampa Bay abs peak error | Tampa Bay abs lowest-level error | Mean RMSE |
|---|---|---|---|---|---|---|
| hermine-2016 | final test, run once | 10 | 0.10 / 0.69 m | 0.16 / 0.79 m | 0.07 / 0.10 m | 0.15 / 0.24 m |
| irma-2017 | final test, run once | 10 | 0.15 / 0.44 m | 0.13 / 0.59 m | 0.08 / 1.39 m | 0.17 / 0.47 m |
| michael-2018 | final test, run once | 10 | 0.16 / 0.82 m | 0.14 / 0.54 m | 0.06 / 0.10 m | 0.14 / 0.30 m |
| eta-2020 | final test, run once | 10 | 0.20 / 0.51 m | 0.20 / 0.76 m | 0.10 / 0.14 m | 0.14 / 0.22 m |
| debby-2024 | final test, run once | 11 | 0.11 / 0.74 m | 0.11 / 0.99 m | 0.06 / 0.10 m | 0.14 / 0.30 m |

### hermine-2016 (final test, run once)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.10 | 0.07 | +41.2 | -0.09 | -0.00 | 0.05 |
| Port Manatee | 0.63 | 0.75 | +0.7 | -0.09 | -0.01 | 0.18 |
| St. Petersburg | 0.72 | 0.88 | +0.4 | -0.10 | -0.01 | 0.22 |
| Old Port Tampa | 0.79 | 1.03 | +0.7 | -0.09 | -0.00 | 0.24 |
| Clearwater Beach | 1.00 | 0.89 | +2.8 | -0.13 | -0.14 | 0.18 |
| Cedar Key | 1.91 | 1.81 | +0.7 | -0.11 | -0.30 | 0.27 |
| Apalachicola | 0.95 | 1.11 | -2.5 | -0.13 | -0.20 | 0.23 |
| Panama City | 0.28 | 0.29 | -1.1 | -0.09 | -0.05 | 0.06 |
| Panama City Beach | 0.31 | 0.31 | -0.7 | -0.07 | -0.05 | 0.07 |
| Pensacola | 0.20 | 0.25 | -2.1 | -0.02 | -0.02 | 0.05 |

### irma-2017 (final test, run once)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.95 | 0.30 | +1.6 | -0.05 | -0.01 | 0.27 |
| Port Manatee | 0.61 | 0.41 | +2.7 | -1.17 | -1.28 | 0.12 |
| St. Petersburg | 0.62 | 0.46 | +1.4 | -1.56 | -1.62 | 0.12 |
| Old Port Tampa | 0.71 | 0.57 | +1.9 | -1.63 | -1.59 | 0.17 |
| Clearwater Beach | 0.42 | 0.39 | -5.5 | -1.19 | -1.08 | 0.10 |
| Cedar Key | 0.74 | 0.72 | -2.5 | -2.78 | -1.78 | 0.51 |
| Apalachicola | 0.03 | 0.00 | +0.9 | -1.12 | -0.95 | 0.08 |
| Panama City | 0.07 | 0.01 | -18.5 | -0.66 | -0.40 | 0.12 |
| Panama City Beach | 0.11 | 0.03 | -17.3 | -0.65 | -0.34 | 0.13 |
| Pensacola | 0.14 | 0.03 | -16.1 | -0.48 | -0.33 | 0.07 |

### michael-2018 (final test, run once)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.08 | 0.12 | +47.6 | -0.15 | -0.00 | 0.14 |
| Port Manatee | 0.46 | 0.50 | +8.6 | -0.11 | -0.07 | 0.12 |
| St. Petersburg | 0.46 | 0.58 | +4.5 | -0.10 | -0.02 | 0.12 |
| Old Port Tampa | 0.48 | 0.63 | -4.3 | -0.07 | -0.05 | 0.13 |
| Clearwater Beach | 0.75 | 0.52 | +6.5 | -0.13 | -0.02 | 0.13 |
| Cedar Key | 1.02 | 0.88 | -0.1 | -0.12 | -0.02 | 0.13 |
| Apalachicola | 2.16 | 1.66 | -0.5 | -0.07 | -0.07 | 0.24 |
| Panama City | 1.35 | 1.13 | +0.9 | -0.05 | -0.00 | 0.14 |
| Panama City Beach | 0.95 | 0.86 | +3.2 | -0.12 | -0.00 | 0.13 |
| Pensacola | 0.47 | 0.42 | +8.1 | -0.14 | -0.00 | 0.10 |

### eta-2020 (final test, run once)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.05 | 0.16 | -2.0 | -0.24 | -0.00 | 0.16 |
| Port Manatee | 0.67 | 0.87 | +1.5 | -0.13 | -0.05 | 0.13 |
| St. Petersburg | 0.82 | 0.99 | +0.9 | -0.11 | -0.03 | 0.12 |
| Old Port Tampa | 0.95 | 1.20 | +0.3 | -0.10 | -0.05 | 0.13 |
| East Bay (unresolved, not averaged) | 1.05 | 1.35 | +0.0 | -0.07 | -0.09 | 0.15 |
| Clearwater Beach | 0.60 | 0.79 | +1.7 | -0.24 | -0.05 | 0.13 |
| Cedar Key | 0.58 | 0.72 | +0.7 | -0.34 | -0.12 | 0.12 |
| Apalachicola | 0.54 | 0.21 | -2.7 | -0.08 | -0.12 | 0.20 |
| Panama City | 0.36 | 0.09 | -18.7 | -0.09 | -0.07 | 0.16 |
| Panama City Beach | 0.32 | 0.11 | +9.2 | -0.13 | -0.07 | 0.11 |
| Pensacola | 0.26 | 0.10 | +6.8 | -0.06 | -0.05 | 0.11 |

### debby-2024 (final test, run once)
| Gauge | Peak measured | Peak model | Timing (h) | Lowest measured | Lowest model | RMSE |
|---|---|---|---|---|---|---|
| Key West | 0.09 | 0.17 | +6.5 | -0.18 | -0.00 | 0.11 |
| Naples Bay, North | 0.85 | 0.84 | -6.1 | -0.10 | -0.15 | 0.16 |
| Port Manatee | 0.90 | 0.96 | -1.0 | -0.09 | -0.13 | 0.15 |
| St. Petersburg | 1.04 | 1.15 | -1.8 | -0.05 | -0.09 | 0.15 |
| Old Port Tampa | 1.18 | 1.35 | -1.6 | -0.08 | -0.11 | 0.18 |
| East Bay (unresolved, not averaged) | 1.18 | 1.47 | -2.7 | -0.15 | -0.15 | 0.22 |
| Clearwater Beach | 0.86 | 0.93 | -1.8 | -0.19 | -0.06 | 0.14 |
| Cedar Key | 1.75 | 1.66 | -1.9 | -0.07 | -0.06 | 0.28 |
| Apalachicola | 0.50 | 0.45 | +2.6 | -0.28 | -0.34 | 0.09 |
| Panama City | 0.26 | 0.13 | +7.1 | -0.10 | -0.16 | 0.07 |
| Panama City Beach | 0.39 | 0.15 | -1.2 | -0.11 | -0.15 | 0.07 |
| Pensacola | 0.30 | 0.11 | -0.7 | -0.05 | -0.15 | 0.12 |

Not averaged: East Bay: moves 0.40 m (Helene peak) and 0.28 m (Ian low) between 150 m and 100 m bay grids; its port channel is not resolved
