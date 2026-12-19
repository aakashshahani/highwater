# Drag law experiment

Written before the runs (2026-12-18).

Production uses Garratt's (1977) linear drag law capped at 0.0020, the cap chosen on
Helene. Zijlema, Van Vledder and Holthuijsen (2012, Coastal Engineering 65) fitted drag
to observations up to hurricane force:

    Cd = (0.55 + 2.97 x - 1.49 x^2) * 1e-3,  x = U10 / 31.5 m/s

It peaks at 2.03e-3 near 31.5 m/s and falls beyond, close to the tuned cap at the
winds that matter most. It has no parameter fitted to any of our storms. Above about
60 m/s the fit itself falls toward zero, beyond its data; there it is held at 1.0e-3.

Decision rule, fixed now: adopt Zijlema if, on Helene alone, its Tampa Bay mean absolute
peak error (resolved gauges) is within 0.03 m of the tuned cap's. Milton, Ian and Idalia
are then rerun and reported whatever they show; they do not enter the decision.

## Result (2026-12-18)

Helene, Tampa Bay, resolved gauges (East Bay left out under the convergence rule):

| Gauge | Measured peak | Tuned cap 0.0020 | Zijlema 2012 |
|---|---|---|---|
| Port Manatee | 1.69 | 1.59 | 1.55 |
| St. Petersburg | 1.75 | 1.72 | 1.67 |
| Old Port Tampa | 1.91 | 1.91 | 1.86 |
| Clearwater Beach | 1.91 | 1.90 | 1.86 |
| Mean absolute error | | 0.035 m | 0.080 m |

Zijlema is 0.045 m worse, outside the 0.03 m allowance: the tuned cap stays. The two laws
differ by 4-5 cm everywhere, the published one running slightly low. Milton, Ian and
Idalia were not run with Zijlema, since it was not adopted.

Re-run on the current engine (commit f546014, `validate/rerun_all.sh`): the same peaks to the
centimetre; mean absolute errors 0.034 m (tuned cap) and 0.078 m (Zijlema), 0.044 m apart.
The decision stands.
