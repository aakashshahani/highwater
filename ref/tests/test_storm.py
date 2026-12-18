"""The parametric storm: the Holland profile's defining properties, wind direction,
forward-motion asymmetry, drag law and track sampling."""
import json
from pathlib import Path

import numpy as np
import pytest

from ref.storm import StormParams, Track, TrackState, drag_coefficient, fields, radius_of_wind

TRACKS = Path(__file__).resolve().parents[2] / "data" / "out" / "tracks"


def still_storm(**kw):
    base = dict(lat=26.0, lon=-84.0, vmax=50.0, pc=95000.0, pn=101300.0, rmw=30000.0, vt_east=0.0, vt_north=0.0)
    base.update(kw)
    return TrackState(**base)


def ring(state, r, n=360):
    b = np.radians(np.arange(n) * 360.0 / n)
    lat = state.lat + np.degrees(r * np.cos(b) / 6371000.0)
    lon = state.lon + np.degrees(r * np.sin(b) / (6371000.0 * np.cos(np.radians(state.lat))))
    return lat, lon, b


def test_pressure_runs_from_the_central_to_the_ambient_value():
    s = still_storm()
    for r, expected in ((10.0, s.pc), (3e6, s.pn), (s.rmw, s.pc + (s.pn - s.pc) * np.exp(-1.0))):
        lat, lon, _ = ring(s, r, 8)
        p, *_ = fields(s, lat, lon)
        assert np.allclose(p, expected, rtol=1e-4)  # the test ring is drawn on a sphere


def test_a_still_storm_peaks_near_the_radius_of_max_wind_at_the_best_track_speed():
    s = still_storm()
    params = StormParams()
    radii = np.linspace(2e3, 2e5, 400)
    speeds = []
    for r in radii:
        lat, lon, _ = ring(s, r, 4)
        _, u, v, _, _ = fields(s, lat, lon, params)
        speeds.append(np.hypot(u, v).mean() / params.avg_factor)
    speeds = np.array(speeds)
    r_peak = radii[np.argmax(speeds)]
    assert abs(r_peak / s.rmw - 1) < 0.08          # Coriolis nudges the peak slightly inward
    assert abs(speeds.max() / s.vmax - 1) < 0.02   # 1-minute surface peak = best-track maximum


def test_winds_turn_counter_clockwise_and_spiral_inward():
    s = still_storm()
    lat, lon, b = ring(s, 60000.0, 36)
    _, u, v, _, _ = fields(s, lat, lon)
    ex, ey = np.sin(b), np.cos(b)        # outward unit vectors (bearing from north)
    radial = u * ex + v * ey
    tangential = -u * ey + v * ex        # positive = counter-clockwise
    assert np.all(tangential > 0)
    assert np.all(radial < 0)
    angle = np.degrees(np.arctan2(-radial, tangential))
    assert np.allclose(angle, StormParams().inflow_deg, atol=0.1)  # ring drawn on a sphere


def test_a_moving_storm_blows_harder_on_its_right():
    s = still_storm(vt_north=8.0)  # moving north at 8 m/s
    params = StormParams()
    lat, lon, b = ring(s, s.rmw, 360)
    _, u, v, _, _ = fields(s, lat, lon, params)
    w = np.hypot(u, v) / params.avg_factor
    east, west = w[90], w[270]
    assert east > west + 4.0
    assert abs(w.max() / s.vmax - 1) < 0.05  # still peaks near the best-track maximum


def test_zijlema_drag_peaks_near_31_m_s_and_is_floored_beyond_its_data():
    p = StormParams(drag_law="zijlema2012")
    w = np.linspace(0, 80, 801)
    cd = drag_coefficient(w, p)
    assert abs(w[np.argmax(cd)] - 31.5) < 0.2
    assert cd.max() == pytest.approx(2.03e-3, abs=1e-5)
    assert drag_coefficient(np.array(10.0), p) == pytest.approx((0.55 + 2.97 / 3.15 - 1.49 / 3.15 ** 2) * 1e-3)
    assert cd.min() >= 1.0e-3 - 1e-12


def test_drag_follows_garratt_then_levels_off():
    params = StormParams()
    assert drag_coefficient(np.array(10.0), params) == pytest.approx(1.42e-3)
    assert drag_coefficient(np.array(60.0), params) == pytest.approx(params.cd_cap)


@pytest.mark.skipif(not (TRACKS / "helene-2024.json").exists(), reason="run data/storms.py first")
def test_track_sampling_hits_each_fix_and_moves_smoothly():
    fixes = json.loads((TRACKS / "helene-2024.json").read_text())["fixes"]
    tr = Track(fixes)
    for i in (3, 8, 12):
        s = tr.at(tr.t[i])
        assert s.lat == pytest.approx(tr.lat[i]) and s.lon == pytest.approx(tr.lon[i])
        assert s.vmax == pytest.approx(tr.vmax[i])
    # Helene raced north-northeast at landfall (about 10 m/s)
    s = tr.at(np.datetime64("2024-09-27T00:00").astype("datetime64[s]").astype(float))
    assert 6.0 < s.vt_north < 14.0 and s.vt_east > 0


@pytest.mark.skipif(not (TRACKS / "helene-2024.json").exists(), reason="run data/storms.py first")
def test_the_model_storm_is_the_right_size_against_best_track_wind_radii():
    """Not a tuning target: a sanity bound. The full comparison is in validate/."""
    fixes = json.loads((TRACKS / "helene-2024.json").read_text())["fixes"]
    tr = Track(fixes)
    t = np.datetime64("2024-09-26T18:00").astype("datetime64[s]").astype(float)
    fix = next(f for f in fixes if f["time"].startswith("2024-09-26T18:00"))
    s = tr.at(t)
    observed = np.array(fix["radii_m"]["64"])  # NE SE SW NW
    model = np.array([radius_of_wind(s, 64 * 0.514444, b, StormParams()) for b in (45, 135, 225, 315)])
    assert np.all(model > 0.4 * observed) and np.all(model < 2.5 * observed)


@pytest.mark.skipif(not (TRACKS / "helene-2024.json").exists(), reason="run data/storms.py first")
def test_the_radii_fitted_storm_passes_through_the_34_and_50_kt_radii():
    """Each quadrant's profile is built through NHC's radii, so it should reproduce them
    closely (forward motion is added back on top); the classic profile is far too compact."""
    fixes = json.loads((TRACKS / "helene-2024.json").read_text())["fixes"]
    fix = next(f for f in fixes if f["time"].startswith("2024-09-26T18:00"))
    t = np.datetime64("2024-09-26T18:00").astype("datetime64[s]").astype(float)
    fitted = Track(fixes, StormParams(wind_model="radii")).at(t)
    classic = Track(fixes, StormParams(wind_model="holland1980")).at(t)
    for kt in (34, 50):
        observed = np.array(fix["radii_m"][str(kt)])
        model = np.array([radius_of_wind(fitted, kt * 0.514444, b, StormParams()) for b in (45, 135, 225, 315)])
        assert np.all(np.abs(model / observed - 1) < 0.2), (kt, model / observed)
    r34_classic = radius_of_wind(classic, 34 * 0.514444, 45, StormParams(wind_model="holland1980"))
    assert r34_classic < 0.7 * fix["radii_m"]["34"][0]


@pytest.mark.skipif(not (TRACKS / "helene-2024.json").exists(), reason="run data/storms.py first")
def test_fitted_winds_always_weaken_outward_from_the_eyewall():
    from ref.storm import PROFILE_R
    fixes = json.loads((TRACKS / "helene-2024.json").read_text())["fixes"]
    track = Track(fixes, StormParams(wind_model="radii"))
    for k in range(len(track.t)):
        outside = PROFILE_R >= track.rmw[k]
        for q in range(4):
            assert np.all(np.diff(track.shape[k, q, outside]) <= 1e-9)
