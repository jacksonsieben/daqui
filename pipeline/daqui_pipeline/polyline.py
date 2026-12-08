"""Encoded Polyline (formato Google), precisão 5 (~1 m)."""


def _encode_value(v: int) -> str:
    v = ~(v << 1) if v < 0 else v << 1
    out = []
    while v >= 0x20:
        out.append(chr((0x20 | (v & 0x1F)) + 63))
        v >>= 5
    out.append(chr(v + 63))
    return "".join(out)


def encode(coords: list[tuple[float, float]], precision: int = 5) -> str:
    """coords em (lat, lon)."""
    factor = 10**precision
    out = []
    plat = plon = 0
    for lat, lon in coords:
        ilat, ilon = round(lat * factor), round(lon * factor)
        out.append(_encode_value(ilat - plat))
        out.append(_encode_value(ilon - plon))
        plat, plon = ilat, ilon
    return "".join(out)
