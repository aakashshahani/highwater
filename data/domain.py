"""The model's outer domain (L0): the eastern Gulf and the West Florida Shelf,
from the Florida Straits to the Big Bend. Every storm in STORMS builds its surge
on this shelf. East edge runs through the Everglades (land, closed boundary)."""

DOMAIN = {
    "south": 23.5,
    "north": 30.5,
    "west": -88.0,
    "east": -80.0,
}

# The bay grid (L1): Tampa Bay with the Pinellas and Manatee Gulf coast.
BAY = {
    "south": 27.30,
    "north": 28.20,
    "west": -83.00,
    "east": -82.35,
}
