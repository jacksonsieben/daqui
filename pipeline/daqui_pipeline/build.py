"""Converte um GTFS extraído em ficheiros compactos para o frontend.

Saída em web/public/data/<feed>/:

  index.json
    {
      "feed", "name", "attribution", "feedVersion", "generatedAt",
      "lines":    [{"id", "name", "color", "textColor", "type"}],
      "patterns": [[patternId, lineIndex, headsign, directionId]],
      "stops":    [[stopId, name, lat, lon, [patternIndex, ...]]]
    }

  shapes/<lineId>.json
    { patternId: encodedPolyline }   (polyline Google, precisão 5)

Só precisamos de saber *que padrões param em que paragens* e o traçado de
cada padrão; os horários (stop_times, ~620 MB na CM) são descartados.
"""

import argparse
import json
import re
import shutil
from datetime import datetime, timezone

import duckdb
from shapely import LineString

from . import FEEDS, OUT_DIR, RAW_DIR
from .polyline import encode

# ~5 m em graus; suficiente para desenhar a linha pelas ruas
SIMPLIFY_TOLERANCE = 0.00005


def csv(path) -> str:
    return f"read_csv('{path}', header=true, all_varchar=true)"


def safe_name(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "_", s)


def build(feed_id: str) -> None:
    src = RAW_DIR / feed_id
    out = OUT_DIR / feed_id
    if not (src / "stops.txt").exists():
        raise SystemExit(f"[{feed_id}] falta {src}/stops.txt — corre primeiro daqui-fetch")

    db = duckdb.connect()
    print(f"[{feed_id}] a ler GTFS de {src}")

    # Um padrão = sequência de paragens + traçado. Numa linha pode haver vários
    # (ida, volta, variantes). Usamos uma viagem representativa por padrão.
    db.execute(f"""
        create table rep as
        select
            coalesce(nullif(pattern_id, ''), shape_id) as pattern_id,
            min(trip_id)        as trip_id,
            any_value(route_id) as route_id,
            any_value(shape_id) as shape_id,
            mode(trip_headsign) as headsign,
            any_value(coalesce(direction_id, '0')) as direction_id
        from {csv(src / 'trips.txt')}
        group by 1
    """)

    db.execute(f"""
        create table routes as
        select route_id,
               coalesce(nullif(route_short_name, ''), route_id) as line_id,
               route_long_name, route_color, route_text_color, route_type
        from {csv(src / 'routes.txt')}
    """)

    print(f"[{feed_id}] a cruzar stop_times com {db.execute('select count(*) from rep').fetchone()[0]} padrões")
    db.execute(f"""
        create table pattern_stops as
        select distinct r.pattern_id, st.stop_id
        from {csv(src / 'stop_times.txt')} st
        join rep r using (trip_id)
    """)

    lines = db.execute("""
        select line_id,
               arg_min(route_long_name, route_id) as name,
               arg_min(route_color, route_id)     as color,
               arg_min(route_text_color, route_id) as text_color,
               arg_min(route_type, route_id)      as type
        from routes
        where route_id in (select route_id from rep)
        group by line_id
        order by line_id
    """).fetchall()
    line_idx = {l[0]: i for i, l in enumerate(lines)}

    patterns = db.execute("""
        select r.pattern_id, ro.line_id, r.headsign, r.direction_id, r.shape_id
        from rep r join routes ro using (route_id)
        order by ro.line_id, r.direction_id, r.pattern_id
    """).fetchall()
    pattern_idx = {p[0]: i for i, p in enumerate(patterns)}

    stops = db.execute(f"""
        select s.stop_id, s.stop_name, cast(s.stop_lat as double), cast(s.stop_lon as double),
               list(ps.pattern_id order by ps.pattern_id)
        from {csv(src / 'stops.txt')} s
        join pattern_stops ps using (stop_id)
        group by all
        order by s.stop_id
    """).fetchall()

    print(f"[{feed_id}] a simplificar traçados")
    shape_ids = {p[4] for p in patterns}
    shape_points: dict[str, list[tuple[float, float]]] = {}
    for shape_id, lat, lon in db.execute(f"""
        select shape_id, cast(shape_pt_lat as double), cast(shape_pt_lon as double)
        from {csv(src / 'shapes.txt')}
        order by shape_id, cast(shape_pt_sequence as integer)
    """).fetchall():
        if shape_id in shape_ids:
            shape_points.setdefault(shape_id, []).append((lat, lon))

    if out.exists():
        shutil.rmtree(out)
    (out / "shapes").mkdir(parents=True)

    shapes_by_line: dict[str, dict[str, str]] = {}
    points_in = points_out = 0
    for pattern_id, line_id, _, _, shape_id in patterns:
        pts = shape_points.get(shape_id)
        if not pts or len(pts) < 2:
            continue
        simplified = list(LineString(pts).simplify(SIMPLIFY_TOLERANCE).coords)
        points_in += len(pts)
        points_out += len(simplified)
        shapes_by_line.setdefault(line_id, {})[pattern_id] = encode(simplified)

    for line_id, shapes in shapes_by_line.items():
        (out / "shapes" / f"{safe_name(line_id)}.json").write_text(
            json.dumps(shapes, separators=(",", ":"))
        )

    feed_version = None
    if (src / "feed_info.txt").exists():
        row = db.execute(f"select feed_version from {csv(src / 'feed_info.txt')} limit 1").fetchone()
        feed_version = row[0] if row else None

    index = {
        "feed": feed_id,
        "name": FEEDS[feed_id]["name"],
        "attribution": FEEDS[feed_id]["attribution"],
        "feedVersion": feed_version,
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "lines": [
            {
                "id": l[0],
                "file": safe_name(l[0]),
                "name": l[1],
                "color": f"#{l[2]}" if l[2] else "#666666",
                "textColor": f"#{l[3]}" if l[3] else "#FFFFFF",
                "type": int(l[4]) if l[4] else 3,
            }
            for l in lines
        ],
        "patterns": [[p[0], line_idx[p[1]], p[2], int(p[3] or 0)] for p in patterns],
        "stops": [
            [s[0], s[1], round(s[2], 6), round(s[3], 6), [pattern_idx[p] for p in s[4]]]
            for s in stops
        ],
    }
    (out / "index.json").write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")))

    size = (out / "index.json").stat().st_size / 1e6
    print(
        f"[{feed_id}] {len(lines)} linhas, {len(patterns)} padrões, {len(stops)} paragens; "
        f"traçados {points_in} → {points_out} pontos; index.json {size:.1f} MB"
    )


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("feeds", nargs="*", default=list(FEEDS), help="feeds a processar")
    for feed_id in p.parse_args().feeds:
        build(feed_id)


if __name__ == "__main__":
    main()
