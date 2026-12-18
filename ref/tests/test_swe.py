"""The reference solver against exact solutions and conservation laws.

Tolerances are set from measured errors with headroom, and each says what it
checks. If a change to the scheme moves an error past its bound, the test fails
and the number in the README has to be re-measured."""
import numpy as np
import pytest

from ref.exact import riemann, thacker_planar
from ref.swe import RHO_WATER, Boundary, Forcing, G, Model


def channel(z_row, dx, west="wall", east="wall"):
    """A 1D problem on a 3-row grid with walls north and south."""
    z = np.tile(z_row, (3, 1))
    return Model(z=z, dx=dx, dy=dx, bc=Boundary(west=west, east=east))


def zeros(m):
    return np.zeros_like(m.z), np.zeros_like(m.z)


# ---------------------------------------------------------------- balance

def test_a_lake_at_rest_stays_at_rest_over_rough_ground_and_islands():
    rng = np.random.default_rng(0)
    ny, nx = 30, 40
    yy, xx = np.mgrid[0:ny, 0:nx]
    z = -2.0 + 1.5 * np.sin(xx / 3.0) * np.cos(yy / 4.0) + 0.3 * rng.standard_normal((ny, nx))
    z[10:15, 20:26] = 1.0  # an island above the water
    for order in (1, 2):
        m = Model(z=z, dx=50.0, dy=50.0, order=order)
        eta0 = np.maximum(np.full_like(z, 0.2), z)
        hu, hv = zeros(m)
        eta, hu, hv, _, steps = m.run(eta0, hu, hv, t_end=600.0)
        assert steps > 50
        assert np.max(np.abs(hu)) < 1e-12 and np.max(np.abs(hv)) < 1e-12
        assert np.max(np.abs(eta - eta0)) < 1e-12


# ---------------------------------------------------------------- dam breaks

@pytest.mark.parametrize("hL,hR,bound", [
    (1.0, 0.1, 0.012),  # wet bed (Stoker): shock + rarefaction
    (1.0, 0.0, 0.020),  # dry bed (Ritter): rarefaction onto dry ground
])
def test_dam_break_matches_the_exact_riemann_solution(hL, hR, bound):
    nx, length, t_end = 400, 100.0, 4.0
    dx = length / nx
    x = (np.arange(nx) + 0.5) * dx - length / 2
    m = channel(np.zeros(nx), dx)
    eta = np.tile(np.where(x < 0, hL, hR), (3, 1))
    hu, hv = zeros(m)
    eta, hu, hv, t, _ = m.run(eta, hu, hv, t_end=t_end)
    h_exact, _ = riemann(hL, 0.0, hR, 0.0, x / t)
    err = np.sum(np.abs(eta[1] - h_exact)) / np.sum(h_exact)
    assert err < bound, f"relative L1 depth error {err:.4f}"
    assert np.all(eta >= 0)


def test_second_order_converges_faster_than_first():
    def error(order, nx):
        length, t_end = 100.0, 3.0
        dx = length / nx
        x = (np.arange(nx) + 0.5) * dx - length / 2
        m = channel(np.zeros(nx), dx)
        m.order = order
        eta = np.tile(np.where(x < 0, 1.0, 0.5), (3, 1))
        hu, hv = zeros(m)
        eta, *_ = m.run(eta, hu, hv, t_end=t_end)
        h_exact, _ = riemann(1.0, 0.0, 0.5, 0.0, x / t_end)
        return np.mean(np.abs(eta[1] - h_exact))

    e1 = [error(1, n) for n in (100, 200)]
    e2 = [error(2, n) for n in (100, 200)]
    assert e2[1] < 0.7 * e1[1]          # sharper at the same resolution
    assert e2[0] / e2[1] > 1.6          # error falls quickly with resolution (a shock caps it near 2)


# ---------------------------------------------------------------- moving shoreline

def test_thacker_planar_oscillation_with_a_moving_shoreline():
    n, L = 100, 4.0
    d = L / n
    c = (np.arange(n) + 0.5) * d
    X, Y = np.meshgrid(c, c)
    z, h0, u0, v0, omega = thacker_planar(X, Y, 0.0)
    m = Model(z=z, dx=d, dy=d)
    eta = z + h0
    hu, hv = h0 * u0, h0 * v0
    volume0 = np.sum(eta - z)
    period = 2 * np.pi / omega
    eta, hu, hv, t, _ = m.run(eta, hu, hv, t_end=period)
    _, h_exact, _, _, _ = thacker_planar(X, Y, t)
    h = eta - z
    err = np.sum(np.abs(h - h_exact)) / np.sum(h_exact)
    assert err < 0.12, f"relative L1 depth error after one period {err:.3f}"
    assert abs(np.sum(h) - volume0) / volume0 < 1e-12
    assert np.min(h) >= 0


# ---------------------------------------------------------------- conservation

def test_mass_is_conserved_exactly_in_a_closed_basin_with_drying():
    rng = np.random.default_rng(1)
    ny, nx = 40, 50
    yy, xx = np.mgrid[0:ny, 0:nx]
    z = -1.0 + 0.04 * xx + 0.2 * rng.standard_normal((ny, nx))
    eta = np.maximum(0.3 + 0.5 * np.exp(-((xx - 10) ** 2 + (yy - 20) ** 2) / 20.0), z)
    m = Model(z=z, dx=20.0, dy=20.0, forcing=Forcing(manning=0.03))
    hu, hv = zeros(m)
    v0 = np.sum(eta - z)
    eta, hu, hv, _, _ = m.run(eta, hu, hv, t_end=900.0)
    assert abs(np.sum(eta - z) - v0) / v0 < 1e-12
    assert np.min(eta - z) >= 0


# ---------------------------------------------------------------- open boundaries

@pytest.mark.parametrize("east,most", [("radiate", 0.03), ("eta", 1.0), ("wall", 1.0)])
def test_an_outgoing_wave_leaves_through_a_radiating_edge(east, most):
    """A pulse runs east and out. Whatever is left in the east half afterwards is
    reflection: a radiating edge must pass the wave; a held level or a wall bounces it."""
    n, dx, depth = 400, 1000.0, 50.0
    x = (np.arange(n) + 0.5) * dx
    m = Model(z=np.full((3, n), -depth), dx=dx, dy=dx, bc=Boundary(west="wall", east=east, eta=lambda t, e: 0.0))
    eta0 = np.tile(0.2 * np.exp(-((x - 300e3) / 10e3) ** 2), (3, 1))
    eta, *_ = m.run(eta0.copy(), 0 * eta0, 0 * eta0, t_end=200e3 / np.sqrt(G * depth))
    reflected = np.abs(eta[1, x > 200e3]).max() / 0.1
    if east == "radiate":
        assert reflected < most, f"reflected {reflected:.1%}"
    else:
        assert reflected > 0.5  # the comparison: these edges really do bounce it back


def test_a_radiating_edge_brings_the_outside_level_in():
    """Raise the outside sea level by 0.3 m: the basin fills to it and stays there."""
    n, dx, depth = 60, 500.0, 10.0
    m = Model(z=np.full((3, n), -depth), dx=dx, dy=dx, bc=Boundary(west="wall", east="radiate", eta=lambda t, e: 0.3),
              forcing=Forcing(manning=0.03))
    eta = np.zeros((3, n))
    eta, hu, hv, _, _ = m.run(eta, 0 * eta, 0 * eta, t_end=6 * 3600.0)
    assert np.allclose(eta, 0.3, atol=0.01)


# ---------------------------------------------------------------- forcing

def test_steady_wind_setup_matches_the_balance_of_wind_and_surface_slope():
    """Start from the analytic set-up (surface slope = wind stress / (rho g h)) and
    check the solver holds it: no flow develops and the slope stays put."""
    nx, dx, depth, tau = 100, 100.0, 5.0, 0.5
    m = channel(np.full(nx, -depth), dx)
    m.forcing = Forcing(wind_stress=lambda t: (np.full_like(m.z, tau), np.zeros_like(m.z)), manning=0.03)
    profile = np.zeros(nx)
    for _ in range(20):  # fixed point: eta' = tau / (rho g (H + eta)), zero mean
        slope = tau / (RHO_WATER * G * (depth + profile))
        profile = np.concatenate([[0.0], np.cumsum(0.5 * (slope[1:] + slope[:-1]) * dx)])
        profile -= profile.mean()
    eta0 = np.tile(profile, (3, 1))
    hu, hv = zeros(m)
    eta, hu, hv, _, _ = m.run(eta0.copy(), hu, hv, t_end=6 * 3600.0)
    # The cell against each wall can't see the slope through its mirrored ghost, so it
    # keeps a small velocity (no mass crosses the wall). The interior must hold still.
    assert np.max(np.abs(hu[:, 1:-1])) < 1e-4  # m^2/s
    assert np.max(np.abs(hu)) < 5e-3
    assert np.max(np.abs(eta - eta0)) < 0.02 * np.ptp(profile)


def test_an_inertial_oscillation_turns_a_current_clockwise_at_rate_f():
    f = 1e-4
    m = Model(z=np.full((8, 8), -10.0), dx=1000.0, dy=1000.0,
              bc=Boundary("periodic", "periodic", "periodic", "periodic"),
              forcing=Forcing(coriolis=f))
    eta = np.zeros_like(m.z)
    hu, hv = np.full_like(m.z, 10.0), np.zeros_like(m.z)  # u = 1 m/s
    t_end = np.pi / (2 * f)  # a quarter of the inertial period
    eta, hu, hv, t, _ = m.run(eta, hu, hv, t_end=t_end, dt_max=60.0)
    u, v = hu / 10.0, hv / 10.0
    assert np.allclose(u, np.cos(f * t), atol=2e-3)
    assert np.allclose(v, -np.sin(f * t), atol=2e-3)


def test_low_pressure_raises_the_sea_by_the_inverse_barometer():
    n, d = 40, 2000.0
    yy, xx = np.mgrid[0:n, 0:n]
    dp = -5000.0 * np.exp(-((xx - 20) ** 2 + (yy - 20) ** 2) / 40.0)
    m = Model(z=np.full((n, n), -20.0), dx=d, dy=d,
              forcing=Forcing(pressure=lambda t: dp, manning=0.03))
    eta, hu, hv = np.zeros_like(m.z), np.zeros_like(m.z), np.zeros_like(m.z)
    eta, hu, hv, _, _ = m.run(eta, hu, hv, t_end=3 * 86400.0)
    expected = -(dp - dp.mean()) / (RHO_WATER * G)
    peak = expected.max()
    assert abs(eta.max() / peak - 1) < 0.03
    assert np.max(np.abs(eta - expected)) < 0.05 * peak


def test_manning_friction_slows_a_uniform_current_like_the_exact_decay():
    n_manning, depth, u0 = 0.03, 2.0, 1.0
    m = Model(z=np.full((4, 4), -depth), dx=100.0, dy=100.0,
              bc=Boundary("periodic", "periodic", "periodic", "periodic"),
              forcing=Forcing(manning=n_manning))
    eta = np.zeros_like(m.z)
    hu, hv = np.full_like(m.z, u0 * depth), np.zeros_like(m.z)
    eta, hu, hv, t, _ = m.run(eta, hu, hv, t_end=600.0, dt_max=0.5)
    k = G * n_manning ** 2 / depth ** (4 / 3)
    exact = u0 / (1 + k * u0 * t)
    assert np.allclose(hu / depth, exact, rtol=0.01)
