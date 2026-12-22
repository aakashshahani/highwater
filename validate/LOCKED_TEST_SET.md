# Locked test set

Locked on 2026-12-18, before any physics change made after seeing the first held-out
results (Ian, Milton, Idalia). These storms are not downloaded, run or looked at until
every physics change is final; then each is run once and reported as is.

| Storm | Why it tests the model |
|---|---|
| Irma 2017 | Tampa Bay drained (blowout) as the storm passed east of it |
| Eta 2020 | Tropical-storm surge into Tampa Bay from offshore |
| Michael 2018 | Category 5 landfall on the Panhandle: big surge on the shelf |
| Hermine 2016 | Big Bend surge (Cedar Key) |
| Debby 2024 | Big Bend landfall, Tampa Bay on the storm's right side |

What may still change before they are run, and why it is not tuning on them: anything
fixed must be justified by physics or by a test that does not use these storms.

## The rules, fixed on 2026-12-22 before anything about these storms was downloaded

The physics is final: engine, storm model, drag ceilings (0.0020 with the track's winds, 0.0030
with HRRR's, both chosen on Helene) and grids stay as they were for the four storms already
reported. First a control: the same code must reproduce the committed Helene run exactly.

- **Windows** (`data/final_test.json`): from 54 hours before to 24 hours after landfall on
  Florida's Gulf coast, rounded to the nearest 6 hours (ties outward). Landfall times are from the Hurricane
  Center's storm reports. Irma's is Marco Island, its last one.
- **Runs**: each storm once with the track's winds and once with HRRR's (`validate/final_test.sh`,
  which refuses a second run). The track's winds are the main result, as in the README.
- **Scoring**: `validate/scoring.py` and `validate/summary.py` as they are, with the same two gauges
  left out (Fort Myers, East Bay) and no others. A gauge without a NAVD88 record for a storm is
  not scored, as before.
- **Reported**: both tables in full, next to what "no surge" scores, whichever is better. The README
  says for each storm whether the model beats "no surge", including where it does not.
- **If something breaks**: a storm whose data is missing or whose run is stopped by the engine's
  own checks is listed as such. A bug fix that changes any result means these storms can no
  longer be called unseen, and the report has to say so.

Found while downloading, before any run: NOAA's archive lacks HRRR's surface file for some hours.
For one hour each of Irma and Eta the pressure-level file of the same analysis is there, with the same
three fields, and is used. Where both files exist (2017-09-09 18Z, 2020-11-12 12Z) their values are
identical at every grid point. Hermine lacks 21 of its 79 hours and in 2016 the other file had
no 10 m wind, so Hermine is run with the track's winds only. Nothing was filled in.

## Result, 2026-12-22

The control reproduced Helene exactly. All nine runs finished, on commit d63b838, and the model beats
"no surge" on every average in both tables: `validate/out/summary_final.md` (the track's winds) and
`validate/out/summary_final_hrrr.md`. Nothing was rerun. These storms are now seen: a later change to
the physics can't be tested on them as unseen.
