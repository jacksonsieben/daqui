"""Converte GTFS extraídos em ficheiros compactos para o frontend.

Saída em web/public/data/:

  feeds.json            lista de feeds gerados (ordem de carregamento)

  <feed>/index.json
    {
      "feed", "name", "attribution", "website", "feedVersion", "generatedAt",
      "lines":    [{"id", "file", "name", "color", "textColor", "type"}],
      "patterns": [[patternId, lineIndex, headsign, directionId]],
      "stops":    [[stopId, name, lat, lon, [patternIndex, ...]]]
    }

  <feed>/shapes/<line.file>.json
    { patternId: encodedPolyline }   (polyline Google, precisão 5)

  <feed>/network.json
    [[índices de paragens], [minutos desde a 1.ª], [vértice no traçado], [perfis]]
    por padrão

  <feed>/dep-<u|s|d>.json
    [[[partidas do perfil 0], [perfil 1], ...], ...] por padrão, para um tipo de dia

  <feed>/times/<line.file>.json
    { patternId: {
        "s": [[stopId, minutos desde a 1.ª paragem, índice do vértice no traçado], ...],
        "p": [perfil, ...],
        "d": {"u": [[partidas do perfil 0], ...], "s": ..., "d": ...}
    } }

Perfil de tempo: para cada posição de "s", minutos desde a 1.ª paragem que a
viagem serve (null = não para lá). Hora numa paragem = partida + perfil[k].
Viagens com tempos a ≤ 2 min umas das outras partilham o perfil.
"s" traz os tempos da viagem representativa (a com mais paragens).

Um *padrão* é um percurso de uma linha (sentido/variante). Guardamos só que
padrões param em que paragens e o traçado de cada um; os horários são
descartados.

GTFS imperfeitos são tolerados:
  - sem pattern_id      → padrão = shape_id, ou rota + sentido
  - sem shape           → traçado = paragens ligadas por ordem
  - sem trip_headsign   → destino = última paragem
"""

import argparse
import csv as _csv
import json
import re
from datetime import date, datetime, timezone
from pathlib import Path

import duckdb
from shapely import LineString

from . import FEEDS, OUT_DIR, RAW_DIR, basic_route_type
from .polyline import encode
from .timetable import Profile, align, cluster, active_services, representative_dates, snap_stops

# ~5 m em graus; suficiente para desenhar a linha pelas ruas
SIMPLIFY_TOLERANCE = 0.00005


def csv(path: Path) -> str:
    return f"read_csv('{path}', header=true, all_varchar=true)"


def columns(path: Path) -> set[str]:
    with open(path, encoding="utf-8-sig", newline="") as f:
        return {c.strip() for c in next(_csv.reader(f))}


def col(cols: set[str], name: str) -> str:
    """A coluna, ou NULL se o ficheiro não a tem."""
    return f"nullif(trim({name}), '')" if name in cols else "null"


def safe_name(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "_", s)


def build(feed_id: str) -> dict:
    cfg = FEEDS[feed_id]
    src = RAW_DIR / feed_id
    out = OUT_DIR / feed_id
    if not (src / "stops.txt").exists():
        raise SystemExit(f"[{feed_id}] falta {src}/stops.txt — corre primeiro daqui-fetch")

    db = duckdb.connect()
    print(f"[{feed_id}] a ler GTFS de {src}")

    tcols = columns(src / "trips.txt")
    rcols = columns(src / "routes.txt")
    has_shapes = (src / "shapes.txt").exists()

    line_expr = cfg.get("line_id", "coalesce(nullif(route_short_name, ''), route_id)")
    db.execute(f"""
        create table routes as
        select route_id,
               {line_expr} as line_id,
               {cfg.get('line_name', col(rcols, 'route_long_name'))} as long_name,
               {col(rcols, 'route_color')}      as color,
               {col(rcols, 'route_text_color')} as text_color,
               cast(route_type as integer)      as route_type
        from {csv(src / 'routes.txt')}
        where {cfg.get('route_filter', 'true')}
    """)

    shape = col(tcols, "shape_id") if has_shapes else "null"
    db.execute(f"""
        create table trips as
        select trip_id, route_id,
               coalesce({col(tcols, 'pattern_id')}, {shape},
                        route_id || ':' || coalesce({col(tcols, 'direction_id')}, '0')) as pattern_id,
               {shape} as shape_id,
               {col(tcols, 'trip_headsign')} as headsign,
               service_id,
               cast(coalesce({col(tcols, 'direction_id')}, '0') as integer) as direction_id
        from {csv(src / 'trips.txt')}
        where route_id in (select route_id from routes)
    """)

    print(f"[{feed_id}] a ler stop_times")
    db.execute(f"""
        create table st as
        select st.trip_id, st.stop_id, cast(st.stop_sequence as integer) as seq,
               -- minutos desde as 00:00 (pode passar de 1440 depois da meia-noite)
               cast(split_part(coalesce(nullif(st.departure_time, ''), st.arrival_time), ':', 1) as integer) * 60
             + cast(split_part(coalesce(nullif(st.departure_time, ''), st.arrival_time), ':', 2) as integer) as t
        from {csv(src / 'stop_times.txt')} st
        semi join trips t on t.trip_id = st.trip_id
    """)

    # Viagem representativa de cada padrão: a com mais paragens (as viagens
    # curtas/parciais não servem para desenhar o percurso nem dar o destino).
    db.execute("""
        create table rep as
        with n as (select trip_id, count(*) as n from st group by 1)
        select t.pattern_id,
               arg_max(t.trip_id, n.n)      as trip_id,
               any_value(t.route_id)        as route_id,
               any_value(t.shape_id)        as shape_id,
               mode(t.headsign)             as headsign,
               mode(t.direction_id)         as direction_id
        from trips t join n using (trip_id)
        group by 1
    """)

    # Todas as paragens servidas por qualquer viagem do padrão
    db.execute("""
        create table pattern_stops as
        select distinct t.pattern_id, st.stop_id
        from st join trips t using (trip_id)
    """)

    db.execute(f"""
        create table stops as
        select stop_id, stop_name as name,
               cast(stop_lat as double) as lat, cast(stop_lon as double) as lon
        from {csv(src / 'stops.txt')}
    """)

    # Sequência de paragens da viagem representativa (destino + traçado de recurso)
    rep_stops: dict[str, list[tuple[str, float, float, str, int]]] = {}
    for pattern_id, name, lat, lon, stop_id, t in db.execute("""
        select r.pattern_id, s.name, s.lat, s.lon, s.stop_id, st.t
        from rep r join st using (trip_id) join stops s using (stop_id)
        order by r.pattern_id, st.seq
    """).fetchall():
        rep_stops.setdefault(pattern_id, []).append((name, lat, lon, stop_id, t))

    # Perfis de tempo de cada padrão: cada viagem é alinhada às posições da
    # viagem representativa; perfis a ≤ 2 min uns dos outros juntam-se. As
    # partidas ficam separadas por perfil e por tipo de dia.
    days = representative_dates(date.today())
    services = active_services(src, days)
    raw_profiles: dict[str, list[tuple[Profile, int, list[str], list[int]]]] = {}
    for pattern_id, ids, offs, svcs, starts in db.execute("""
        with tt as (select trip_id, min(t) as start from st group by 1),
        x as (
            select t.pattern_id, t.service_id, tt.start,
                   list(st.stop_id order by st.seq) as ids,
                   list(st.t - tt.start order by st.seq) as offs
            from st join tt using (trip_id) join trips t using (trip_id)
            group by t.pattern_id, st.trip_id, t.service_id, tt.start
        )
        select pattern_id, ids, offs, list(service_id), list(start)
        from x group by pattern_id, ids, offs
    """).fetchall():
        rep_ids = [r[3] for r in rep_stops.get(pattern_id, [])]
        a = align(rep_ids, ids, offs)
        if a:
            prof, shift = a
            raw_profiles.setdefault(pattern_id, []).append((prof, shift, svcs, starts))

    # padrão → (perfis, {dia: [[partidas do perfil 0], [perfil 1], ...]})
    timetables: dict[str, tuple[list[Profile], dict[str, list[list[int]]]]] = {}
    n_profiles = n_raw = 0
    for pattern_id, raws in raw_profiles.items():
        reps, of = cluster([(r[0], len(r[3])) for r in raws])
        deps = {day: [[] for _ in reps] for day in days}
        for (prof, shift, svcs, starts), c in zip(raws, of):
            for svc, start in zip(svcs, starts):
                for day, active in services.items():
                    if svc in active:
                        deps[day][c].append(start + shift)
        # perfis sem partidas em nenhum dia não interessam
        used = [c for c in range(len(reps)) if any(deps[d][c] for d in days)]
        timetables[pattern_id] = (
            [reps[c] for c in used],
            {d: [sorted(deps[d][c]) for c in used] for d in days},
        )
        n_raw += len(raws)
        n_profiles += len(used)
    print(f"[{feed_id}] {n_raw} perfis de tempo → {n_profiles} (agrupados a ≤ 2 min)")

    lines = db.execute("""
        select line_id,
               arg_min(long_name, route_id)  as name,
               arg_min(color, route_id)      as color,
               arg_min(text_color, route_id) as text_color,
               arg_min(route_type, route_id) as type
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

    stops = db.execute("""
        select s.stop_id, s.name, s.lat, s.lon, list(ps.pattern_id order by ps.pattern_id)
        from stops s join pattern_stops ps using (stop_id)
        group by all
        order by s.stop_id
    """).fetchall()

    shape_points: dict[str, list[tuple[float, float]]] = {}
    if has_shapes:
        print(f"[{feed_id}] a ler traçados")
        for shape_id, lat, lon in db.execute(f"""
            select shape_id, cast(shape_pt_lat as double), cast(shape_pt_lon as double)
            from {csv(src / 'shapes.txt')}
            where shape_id in (select shape_id from rep)
            order by shape_id, cast(shape_pt_sequence as integer)
        """).fetchall():
            shape_points.setdefault(shape_id, []).append((lat, lon))

    # Limpa os ficheiros antigos mas mantém as pastas: apagar a pasta faz o
    # servidor do Vite que esteja a correr deixar de servir os novos ficheiros.
    for sub in ("shapes", "times"):
        (out / sub).mkdir(parents=True, exist_ok=True)
        for old in (out / sub).glob("*.json"):
            old.unlink()

    print(f"[{feed_id}] a calcular horários")

    shapes_by_line: dict[str, dict[str, str]] = {}
    times_by_line: dict[str, dict[str, dict]] = {}
    # sequência de paragens de todos os padrões (para transbordos)
    network_seq: dict[str, tuple[list[str], list[int], list[int]]] = {}
    points_in = points_out = from_stops = 0
    for pattern_id, line_id, _, _, shape_id in patterns:
        pts = shape_points.get(shape_id) if shape_id else None
        if not pts or len(pts) < 2:
            pts = [(r[1], r[2]) for r in rep_stops.get(pattern_id, [])]
            from_stops += 1
        if len(pts) < 2:
            continue
        simplified = list(LineString(pts).simplify(SIMPLIFY_TOLERANCE).coords)
        points_in += len(pts)
        points_out += len(simplified)
        shapes_by_line.setdefault(line_id, {})[pattern_id] = encode(simplified)

        seq = rep_stops.get(pattern_id, [])
        if seq:
            t0 = seq[0][4]
            idx = snap_stops(simplified, [(r[1], r[2]) for r in seq])
            profs, deps = timetables.get(pattern_id, ([], {}))
            times_by_line.setdefault(line_id, {})[pattern_id] = {
                "s": [[r[3], r[4] - t0, i] for r, i in zip(seq, idx)],
                "p": profs,
                "d": {k: v for k, v in deps.items() if any(v)},
            }
            network_seq[pattern_id] = (
                [r[3] for r in seq],
                [r[4] - t0 for r in seq],
                idx,
            )

    for line_id, shapes in shapes_by_line.items():
        (out / "shapes" / f"{safe_name(line_id)}.json").write_text(
            json.dumps(shapes, separators=(",", ":"))
        )
    for line_id, times in times_by_line.items():
        (out / "times" / f"{safe_name(line_id)}.json").write_text(
            json.dumps(times, separators=(",", ":"))
        )

    feed_version = None
    if (src / "feed_info.txt").exists() and "feed_version" in columns(src / "feed_info.txt"):
        row = db.execute(f"select feed_version from {csv(src / 'feed_info.txt')} limit 1").fetchone()
        feed_version = row[0] if row else None

    def colors(line_id: str, color: str | None, text: str | None) -> tuple[str, str]:
        if line_id in cfg.get("colors", {}):
            return cfg["colors"][line_id]
        # CP e outros trazem branco como "cor"; não serve para desenhar
        if color and color.upper() not in ("FFFFFF", "000000"):
            return f"#{color.lstrip('#')}", f"#{(text or 'FFFFFF').lstrip('#')}"
        return cfg.get("default_color", ("#666666", "#FFFFFF"))

    fix_type = cfg.get("route_type", lambda _l, t: t)

    def headsign(p) -> str:
        if p[2]:
            return p[2]
        seq = rep_stops.get(p[0])
        return seq[-1][0] if seq else ""

    index = {
        "feed": feed_id,
        "name": cfg["name"],
        "attribution": cfg["attribution"],
        "website": cfg.get("website"),
        "feedVersion": feed_version,
        # data usada para cada tipo de dia nos horários
        "days": {k: d.isoformat() for k, d in days.items()},
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "lines": [
            {
                "id": l[0],
                "file": safe_name(l[0]),
                "name": l[1] or l[0],
                "color": colors(l[0], l[2], l[3])[0],
                "textColor": colors(l[0], l[2], l[3])[1],
                "type": fix_type(l[0], basic_route_type(l[4] if l[4] is not None else 3)),
            }
            for l in lines
        ],
        "patterns": [[p[0], line_idx[p[1]], headsign(p), int(p[3] or 0)] for p in patterns],
        "stops": [
            [s[0], s[1], round(s[2], 6), round(s[3], 6), [pattern_idx[p] for p in s[4]]]
            for s in stops
        ],
    }
    (out / "index.json").write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")))

    # network.json: para cada padrão (pela ordem de index.patterns), as paragens
    # em índices de index.stops, os minutos desde a 1.ª paragem e o vértice
    # no traçado. Só é descarregado quando se ativam os transbordos.
    stop_idx = {s[0]: i for i, s in enumerate(stops)}
    network = []
    for p in patterns:
        ids, offs, verts = network_seq.get(p[0], ([], [], []))
        keep = [k for k, sid in enumerate(ids) if sid in stop_idx]
        profs = timetables.get(p[0], ([], {}))[0]
        network.append([
            [stop_idx[ids[k]] for k in keep],
            [offs[k] for k in keep],
            [verts[k] for k in keep],
            [[pr[k] for k in keep] for pr in profs],
        ])
    (out / "network.json").write_text(json.dumps(network, separators=(",", ":")))

    # dep-<dia>.json: partidas (minutos, 1.ª paragem) de cada padrão nesse tipo
    # de dia, pela ordem de index.patterns. Para os transbordos com horários.
    for day in days:
        dep = [timetables.get(p[0], ([], {}))[1].get(day, []) for p in patterns]
        (out / f"dep-{day}.json").write_text(json.dumps(dep, separators=(",", ":")))

    size = (out / "index.json").stat().st_size / 1e6
    print(
        f"[{feed_id}] {len(lines)} linhas, {len(patterns)} padrões, {len(stops)} paragens; "
        f"traçados {points_in} → {points_out} pontos"
        f"{f' ({from_stops} desenhados pelas paragens)' if from_stops else ''}; "
        f"index.json {size:.2f} MB"
    )
    return index


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("feeds", nargs="*", default=list(FEEDS), help="feeds a processar")
    args = p.parse_args()

    for feed_id in args.feeds:
        if not (RAW_DIR / feed_id / "stops.txt").exists():
            print(f"[{feed_id}] sem GTFS em {RAW_DIR / feed_id}, ignorado")
            continue
        build(feed_id)

    # o manifesto lista tudo o que existe em OUT_DIR, não só o que foi gerado agora
    built = [f for f in FEEDS if (OUT_DIR / f / "index.json").exists()]
    (OUT_DIR / "feeds.json").write_text(json.dumps(built))
    print(f"feeds.json: {built}")


if __name__ == "__main__":
    main()
