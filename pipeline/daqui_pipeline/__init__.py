from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
RAW_DIR = REPO_ROOT / "data" / "raw"
OUT_DIR = REPO_ROOT / "web" / "public" / "data"

FEEDS = {
    "cm": {
        "name": "Carris Metropolitana",
        "url": "https://api.carrismetropolitana.pt/v2/gtfs",
        "attribution": "Carris Metropolitana / TML",
    },
}
