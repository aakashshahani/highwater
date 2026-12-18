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
