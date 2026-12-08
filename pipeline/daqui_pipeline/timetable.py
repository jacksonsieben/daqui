"""Horários compactos: tipos de dia, serviços ativos e posição das paragens no traçado."""

import csv
import math
from datetime import date, timedelta
from pathlib import Path

# Tipos de dia e a data representativa de cada um (a próxima ocorrência)
DAY_TYPES = {"u": 2, "s": 5, "d": 6}  # útil = quarta-feira, sábado, domingo (weekday())
WEEKDAY_COLS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def representative_dates(today: date) -> dict[str, date]:
    """A próxima quarta, sábado e domingo a partir de amanhã."""
    out = {}
    for key, wd in DAY_TYPES.items():
        d = today + timedelta(days=1)
        while d.weekday() != wd:
            d += timedelta(days=1)
        out[key] = d
    return out


def active_services(src: Path, dates: dict[str, date]) -> dict[str, set[str]]:
    """Serviços ativos em cada data, de calendar.txt e/ou calendar_dates.txt."""
    active = {k: set() for k in dates}
    ymd = {k: d.strftime("%Y%m%d") for k, d in dates.items()}

    cal = src / "calendar.txt"
    if cal.exists():
        with open(cal, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                r = {k.strip(): (v or "").strip() for k, v in r.items()}
                for k, d in dates.items():
                    if r["start_date"] <= ymd[k] <= r["end_date"] and r[WEEKDAY_COLS[d.weekday()]] == "1":
                        active[k].add(r["service_id"])

    cd = src / "calendar_dates.txt"
    if cd.exists():
        by_date = {v: k for k, v in ymd.items()}
        with open(cd, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                r = {k.strip(): (v or "").strip() for k, v in r.items()}
                k = by_date.get(r["date"])
                if not k:
                    continue
                if r["exception_type"] == "1":
                    active[k].add(r["service_id"])
                elif r["exception_type"] == "2":
                    active[k].discard(r["service_id"])
    return active


def snap_stops(line: list[tuple[float, float]], stops: list[tuple[float, float]]) -> list[int]:
    """Índice do vértice do traçado mais próximo de cada paragem, sempre a avançar.

    Em linhas circulares a mesma zona aparece no início e no fim; entre os
    vértices quase tão próximos como o melhor (+30 m) fica o primeiro, para a
    sequência não saltar para o fim do traçado.
    """
    if not line:
        return []
    kx = math.cos(math.radians(line[0][0]))
    out: list[int] = []
    start = 0
    for lat, lon in stops:
        dists = [
            math.hypot((lat - a) * 111_320, (lon - b) * 111_320 * kx) for a, b in line[start:]
        ]
        best = min(dists)
        i = next(j for j, d in enumerate(dists) if d <= best + 30)
        start += i
        out.append(start)
    return out


Profile = tuple  # minutos desde a 1.ª paragem servida, por posição; None = não para


def align(rep_ids: list[str], stops: list[str], offs: list[int]) -> tuple[Profile, int] | None:
    """Alinha uma viagem às posições da viagem representativa (paragens pela
    ordem, avançando sempre). Devolve (perfil, deslocamento da partida) com o
    perfil a começar em 0 na 1.ª posição servida; None se servir < 2 posições."""
    prof: list[int | None] = [None] * len(rep_ids)
    j = 0
    for sid, o in zip(stops, offs):
        try:
            p = rep_ids.index(sid, j)
        except ValueError:
            continue
        prof[p] = o
        j = p + 1
    served = [o for o in prof if o is not None]
    if len(served) < 2:
        return None
    first = served[0]
    return tuple(None if o is None else o - first for o in prof), first


def cluster(profiles: list[tuple[Profile, int]], tol: int = 2) -> tuple[list[Profile], list[int]]:
    """Agrupa perfis com as mesmas paragens e tempos a ≤ tol min em todas.
    `profiles` = [(perfil, n.º de viagens)]; o mais frequente representa o
    grupo. Devolve (representantes, grupo de cada perfil de entrada)."""
    order = sorted(range(len(profiles)), key=lambda i: -profiles[i][1])
    reps: list[Profile] = []
    of = [0] * len(profiles)
    for i in order:
        p = profiles[i][0]
        mask = tuple(o is None for o in p)
        for c, r in enumerate(reps):
            if tuple(o is None for o in r) == mask and all(
                a is None or abs(a - b) <= tol for a, b in zip(p, r)
            ):
                of[i] = c
                break
        else:
            of[i] = len(reps)
            reps.append(p)
    return reps, of
