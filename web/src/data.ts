import type { PatternResult, PatternTimes } from "./filters";
import { decodePolyline, distance, type LngLat } from "./geo";

export interface Line {
  id: string;
  file: string;
  name: string;
  color: string;
  textColor: string;
  /** tipo GTFS base: 0 elétrico, 1 metro, 2 comboio, 3 autocarro, 4 barco, 7 ascensor */
  type: number;
}

/** [patternId, lineIndex, headsign, directionId] */
export type Pattern = [string, number, string, number];

/** [stopId, name, lat, lon, patternIndexes] */
export type Stop = [string, string, number, number, number[]];

export interface FeedIndex {
  feed: string;
  name: string;
  attribution: string;
  website: string | null;
  feedVersion: string | null;
  /** data representativa de cada tipo de dia nos horários */
  days?: Record<string, string>;
  generatedAt: string;
  lines: Line[];
  patterns: Pattern[];
  stops: Stop[];
}

export interface NearbyStop {
  feed: Feed;
  stop: Stop;
  distance: number;
}

export interface NearbyLine {
  /** único entre operadores: "<feed>/<linha>" */
  key: string;
  feed: Feed;
  line: Line;
  /** padrões (sentidos/variantes) desta linha que param dentro do raio */
  patterns: Pattern[];
  /** distância da paragem mais próxima desta linha */
  nearest: number;
  /** com filtros de tempo: resultado por padrão e resumo para a lista */
  results?: Map<string, PatternResult>;
  info?: string;
}

export const MODES: Record<number, string> = {
  0: "Elétrico",
  1: "Metro",
  2: "Comboio",
  3: "Autocarro",
  4: "Barco",
  7: "Ascensor",
};

/** ordem de apresentação: modos pesados primeiro */
export const MODE_ORDER = [1, 2, 0, 7, 3, 4];

const base = import.meta.env.BASE_URL;

export class Feed {
  private shapeCache = new Map<string, Promise<Record<string, string>>>();
  private timesCache = new Map<string, Promise<Record<string, PatternTimes>>>();

  private constructor(public readonly index: FeedIndex) {}

  get id() {
    return this.index.feed;
  }

  static async load(feedId: string): Promise<Feed> {
    const res = await fetch(`${base}data/${feedId}/index.json`);
    if (!res.ok) throw new Error(`${feedId}: HTTP ${res.status}`);
    return new Feed(await res.json());
  }

  lineKey(line: Line): string {
    return `${this.id}/${line.id}`;
  }

  stopModes(stop: Stop): Set<number> {
    return new Set(stop[4].map((pi) => this.index.lines[this.index.patterns[pi][1]].type));
  }

  stopsWithin(lat: number, lon: number, radius: number): NearbyStop[] {
    // pré-filtro rápido por caixa antes do haversine
    const dLat = radius / 111_320;
    const dLon = radius / (111_320 * Math.cos((lat * Math.PI) / 180));
    const out: NearbyStop[] = [];
    for (const stop of this.index.stops) {
      if (Math.abs(stop[2] - lat) > dLat || Math.abs(stop[3] - lon) > dLon) continue;
      const d = distance(lat, lon, stop[2], stop[3]);
      if (d <= radius) out.push({ feed: this, stop, distance: d });
    }
    return out;
  }

  linesOfStop(stop: Stop): Line[] {
    const seen = new Set<number>();
    for (const pi of stop[4]) seen.add(this.index.patterns[pi][1]);
    return [...seen].map((li) => this.index.lines[li]);
  }

  /** horários de todos os padrões de uma linha (carregados por linha, como os traçados) */
  times(line: Line): Promise<Record<string, PatternTimes>> {
    let p = this.timesCache.get(line.file);
    if (!p) {
      p = fetch(`${base}data/${this.id}/times/${line.file}.json`).then((r) => (r.ok ? r.json() : {}));
      this.timesCache.set(line.file, p);
    }
    return p;
  }

  async shape(line: Line, patternId: string): Promise<LngLat[] | null> {
    let p = this.shapeCache.get(line.file);
    if (!p) {
      p = fetch(`${base}data/${this.id}/shapes/${line.file}.json`).then((r) => r.json());
      this.shapeCache.set(line.file, p);
    }
    const encoded = (await p)[patternId];
    return encoded ? decodePolyline(encoded) : null;
  }
}

/** Todos os operadores carregados, vistos como uma só rede. */
export class Network {
  private constructor(
    public readonly feeds: Feed[],
    public readonly failed: string[],
  ) {}

  static async load(): Promise<Network> {
    const res = await fetch(`${base}data/feeds.json`);
    if (!res.ok) throw new Error(`feeds.json: HTTP ${res.status}`);
    const ids: string[] = await res.json();
    const results = await Promise.allSettled(ids.map((id) => Feed.load(id)));
    const feeds: Feed[] = [];
    const failed: string[] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") feeds.push(r.value);
      else {
        failed.push(ids[i]);
        console.error(r.reason);
      }
    });
    return new Network(feeds, failed);
  }

  /** modos presentes nos dados, na ordem de MODES */
  modes(): number[] {
    const present = new Set(this.feeds.flatMap((f) => f.index.lines.map((l) => l.type)));
    return MODE_ORDER.filter((m) => present.has(m));
  }

  stopsWithin(lat: number, lon: number, radius: number, modes: Set<number>): NearbyStop[] {
    return this.feeds
      .flatMap((f) => f.stopsWithin(lat, lon, radius))
      .filter(({ feed, stop }) => [...feed.stopModes(stop)].some((m) => modes.has(m)))
      .sort((a, b) => a.distance - b.distance);
  }

  linesAt(nearby: NearbyStop[], modes: Set<number>): NearbyLine[] {
    const byKey = new Map<string, NearbyLine>();
    for (const { feed, stop, distance: d } of nearby) {
      for (const pi of stop[4]) {
        const pattern = feed.index.patterns[pi];
        const line = feed.index.lines[pattern[1]];
        if (!modes.has(line.type)) continue;
        const key = feed.lineKey(line);
        let entry = byKey.get(key);
        if (!entry) {
          entry = { key, feed, line, patterns: [], nearest: d };
          byKey.set(key, entry);
        }
        if (!entry.patterns.includes(pattern)) entry.patterns.push(pattern);
        entry.nearest = Math.min(entry.nearest, d);
      }
    }
    return [...byKey.values()].sort(
      (a, b) =>
        // modos pesados primeiro (metro, comboio), depois por distância
        MODE_ORDER.indexOf(a.line.type) - MODE_ORDER.indexOf(b.line.type) ||
        a.nearest - b.nearest ||
        a.line.id.localeCompare(b.line.id, "pt", { numeric: true }),
    );
  }

  feed(id: string): Feed | undefined {
    return this.feeds.find((f) => f.id === id);
  }
}
