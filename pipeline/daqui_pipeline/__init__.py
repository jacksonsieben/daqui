import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
RAW_DIR = REPO_ROOT / "data" / "raw"
OUT_DIR = REPO_ROOT / "web" / "public" / "data"

# Tipos GTFS usados no frontend
TRAM, SUBWAY, RAIL, BUS, FERRY, FUNICULAR = 0, 1, 2, 3, 4, 7


def basic_route_type(t: int) -> int:
    """Converte os tipos GTFS estendidos (100–1700) nos tipos base."""
    if t < 100:
        return t
    return {1: RAIL, 2: BUS, 4: SUBWAY, 7: BUS, 9: TRAM, 10: FERRY, 12: FERRY}.get(t // 100, BUS)


def _carris_type(line_id: str, route_type: int) -> int:
    # O GTFS da Carris marca tudo como autocarro. As linhas "E" são elétricos,
    # exceto 51E–55E: ascensores (Glória, Bica), elevador (Santa Justa) e
    # funicular (Graça).
    if re.fullmatch(r"5\dE", line_id):
        return FUNICULAR
    return TRAM if line_id.endswith("E") else route_type


# Cada feed pode ter correções:
#   line_id         expressão SQL sobre routes.txt que dá o id visível da linha
#   line_name       expressão SQL para o nome da linha (por omissão route_long_name)
#   route_filter    expressão SQL sobre routes.txt: só estas rotas entram
#   default_color   cor quando o GTFS não traz route_color
#   colors          cores fixas por id de linha
#   route_type      função (line_id, route_type) -> route_type
FEEDS: dict[str, dict] = {
    "cm": {
        "name": "Carris Metropolitana",
        "url": "https://api.carrismetropolitana.pt/v2/gtfs",
        "attribution": "Carris Metropolitana / TML",
        "website": "https://carrismetropolitana.pt",
    },
    "carris": {
        "name": "Carris",
        "url": "https://gateway.carris.pt/gateway/gtfs/api/v2.8/GTFS",
        "attribution": "Carris",
        "website": "https://www.carris.pt",
        "default_color": ("#FFC20E", "#000000"),
        "route_type": _carris_type,
    },
    "metro": {
        "name": "Metro de Lisboa",
        "url": "https://www.metrolisboa.pt/google_transit/googleTransit.zip",
        "attribution": "Metropolitano de Lisboa",
        "website": "https://www.metrolisboa.pt",
        # route_short_name é "Az", "Am"…; o nome da linha é mais claro
        "line_id": "route_long_name",
    },
    "fertagus": {
        "name": "Fertagus",
        "url": "https://www.fertagus.pt/GTFSTMLzip/Fertagus_GTFS.zip",
        "attribution": "Fertagus",
        "website": "https://www.fertagus.pt",
    },
    "cp": {
        "name": "CP",
        "url": "https://publico.cp.pt/gtfs/gtfs.zip",
        "attribution": "CP – Comboios de Portugal",
        "website": "https://www.cp.pt",
        # feed nacional: só os urbanos de Lisboa
        "route_filter": "route_short_name in ('Linha de Sintra', 'Linha de Cascais', "
        "'Linha da Azambuja', 'Linha do Sado')",
        "line_id": "regexp_replace(route_short_name, '^Linha d[aeo] ', '')",
        "line_name": "route_short_name",
        "colors": {
            "Sintra": ("#0E8A3F", "#FFFFFF"),
            "Cascais": ("#E5007D", "#FFFFFF"),
            "Azambuja": ("#E6332A", "#FFFFFF"),
            "Sado": ("#00A0DF", "#FFFFFF"),
        },
    },
}
