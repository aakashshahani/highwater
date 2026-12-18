# Convergence

All runs from commit d60c5fd, clean.

For Helene (surge) and Ian (the bay draining), each variant changes one thing from the production run: storm forcing refreshed every 60 s instead of 300 s, a smaller time step (CFL 0.30 instead of 0.45), the bay grid at 100 m instead of 150 m, and the Gulf grid at 1.25 km instead of 2.5 km. Reported: the change in modelled peak and lowest level at the Tampa Bay gauges, and in RMSE against the gauges.

## helene-2024

| Variant | Largest change in peak | Largest change in lowest level | Mean change in RMSE |
|---|---|---|---|
| forcing every 60 s | 0.000 m | 0.000 m | -0.001 m |
| time step CFL 0.30 | 0.000 m | 0.001 m | +0.000 m |
| bay grid 100 m | 0.398 m | 0.062 m | +0.048 m |
| Gulf grid 1.25 km | 0.010 m | 0.017 m | -0.006 m |

Per gauge, production grid against the 100 m bay grid (peak, lowest level, metres):

| Gauge | Measured | 150 m | 100 m |
|---|---|---|---|
| Port Manatee | 1.69 / -0.03 | 1.59 / -0.11 | 1.60 / -0.11 |
| St. Petersburg | 1.75 / -0.10 | 1.72 / -0.06 | 1.72 / -0.06 |
| Old Port Tampa | 1.91 / -0.10 | 1.91 / -0.09 | 1.92 / -0.09 |
| East Bay | 2.03 / -0.09 | 2.13 / -0.16 | 1.73 / -0.09 |
| Clearwater Beach | 1.91 / -0.09 | 1.90 / -0.07 | 1.91 / -0.06 |

## ian-2022

| Variant | Largest change in peak | Largest change in lowest level | Mean change in RMSE |
|---|---|---|---|
| forcing every 60 s | 0.000 m | 0.000 m | +0.000 m |
| time step CFL 0.30 | 0.000 m | 0.001 m | +0.000 m |
| bay grid 100 m | 0.008 m | 0.283 m | +0.047 m |
| Gulf grid 1.25 km | 0.001 m | 0.004 m | +0.000 m |

Per gauge, production grid against the 100 m bay grid (peak, lowest level, metres):

| Gauge | Measured | 150 m | 100 m |
|---|---|---|---|
| Port Manatee | 0.03 / -1.64 | 0.04 / -1.25 | 0.05 / -1.24 |
| St. Petersburg | 0.04 / -2.06 | 0.01 / -1.48 | 0.01 / -1.48 |
| Old Port Tampa | 0.04 / -2.22 | 0.00 / -1.76 | 0.00 / -1.75 |
| East Bay | 0.09 / -2.71 | 0.00 / -0.66 | 0.00 / -0.38 |
| Clearwater Beach | 0.06 / -1.45 | 0.03 / -1.00 | 0.02 / -1.02 |
