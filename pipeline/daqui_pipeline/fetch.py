"""Descarrega os feeds GTFS e extrai-os para data/raw/<feed>/."""

import argparse
import shutil
import urllib.request
import zipfile

from . import FEEDS, RAW_DIR

USER_AGENT = "daqui/0.1 (+https://github.com/jacksonsieben/daqui)"


def fetch(feed_id: str) -> None:
    feed = FEEDS[feed_id]
    dest = RAW_DIR / feed_id
    zip_path = RAW_DIR / f"{feed_id}.zip"
    RAW_DIR.mkdir(parents=True, exist_ok=True)

    print(f"[{feed_id}] a descarregar {feed['url']}")
    req = urllib.request.Request(feed["url"], headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req) as resp, open(zip_path, "wb") as f:
        shutil.copyfileobj(resp, f)

    if dest.exists():
        shutil.rmtree(dest)
    with zipfile.ZipFile(zip_path) as z:
        z.extractall(dest)
    print(f"[{feed_id}] extraído para {dest}")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("feeds", nargs="*", default=list(FEEDS), help="feeds a descarregar")
    feeds = p.parse_args().feeds
    failed = []
    for feed_id in feeds:
        try:
            fetch(feed_id)
        except Exception as e:  # um operador em baixo não impede os outros
            print(f"[{feed_id}] ERRO: {e}")
            failed.append(feed_id)
    if failed:
        print(f"falharam: {', '.join(failed)}")
    if len(failed) == len(feeds):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
