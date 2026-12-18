"""The night-lights sampler: exact on maps whose answer is known."""
import lights
import numpy as np

# a map 1/240 degree per pixel (Black Marble's 15 arc-seconds), west edge -83, north edge 28
D = 1 / 240


def test_constant_map_gives_the_constant_at_any_cell_size():
    a = np.full((240, 240), 0.37)
    lat, lon = np.meshgrid(np.linspace(27.2, 27.8, 7), np.linspace(-82.8, -82.2, 9), indexing="ij")
    for dx in (100.0, 2500.0, 20000.0):
        v = lights.sample(a, -83.0, 28.0, D, D, lat, lon, dx)
        assert np.allclose(v, 0.37)


def test_small_cells_interpolate_between_pixel_centres():
    a = np.zeros((10, 10))
    a[:, 5:] = 1.0                       # columns 5.. lit: a step between pixel centres 4.5 and 5.5
    lat = np.full(3, 28.0 - 5.5 * D)
    lon = -83.0 + np.array([4.5, 5.0, 5.5]) * D
    v = lights.sample(a, -83.0, 28.0, D, D, lat, lon, 100.0)
    assert np.allclose(v, [0.0, 0.5, 1.0])


def test_large_cells_average_their_footprint():
    a = np.zeros((240, 240))
    a[:, 120:] = 1.0                     # east half lit
    lat = np.array([27.5])
    lon = np.array([-82.5])              # the cell centre sits on the boundary
    # a cell ~20 pixels wide east-west straddles it evenly
    dx = 20 * D * lights.M_PER_DEG * np.cos(np.radians(27.5))
    v = lights.sample(a, -83.0, 28.0, D, D, lat, lon, dx)
    assert abs(v[0] - 0.5) < 0.03


def test_blur_keeps_the_mean_and_the_shape():
    a = np.zeros((30, 40))
    a[15, 20] = 1.0
    b = lights.blur(a, 1.0)
    assert b.shape == a.shape
    assert abs(b.sum() - 1.0) < 1e-9
    assert b[15, 20] == b.max() and np.isclose(b[14, 20], b[16, 20]) and np.isclose(b[15, 19], b[15, 21])
