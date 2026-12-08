import { decodePolyline, distance, type LngLat } from "./geo";

export interface Line {
  id: string;
  file: string;
  name: string;
  color: string;
  textColor: string;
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
  feedVersion: string | null;
  generatedAt: string;
  lines: Line[];
  patterns: Pattern[];
  stops: Stop[];
}

export interface NearbyStop {
  stop: Stop;
  distance: number;
}

export interface NearbyLine {
  line: Line;
  /** padrões (sentidos/variantes) desta linha que param dentro do raio */
  patterns: Pattern[];
  /** distância da paragem mais próxima desta linha */
  nearest: number;
  stops: number;
}

const base = import.meta.env.BASE_URL;

export class Feed {
  private shapeCache = new Map<string, Promise<Record<string, string>>>();

  private constructor(public readonly index: FeedIndex) {}

  static async load(feedId: string): Promise<Feed> {
    const res = await fetch(`${base}data/${feedId}/index.json`);
    if (!res.ok) throw new Error(`Falha a carregar ${feedId}: ${res.status}`);
    return new Feed(await res.json());
  }

  stopsWithin(lat: number, lon: number, radius: number): NearbyStop[] {
    // pré-filtro rápido por caixa antes do haversine
    const dLat = radius / 111_320;
    const dLon = radius / (111_320 * Math.cos((lat * Math.PI) / 180));
    const out: NearbyStop[] = [];
    for (const stop of this.index.stops) {
      if (Math.abs(stop[2] - lat) > dLat || Math.abs(stop[3] - lon) > dLon) continue;
      const d = distance(lat, lon, stop[2], stop[3]);
      if (d <= radius) out.push({ stop, distance: d });
    }
    return out.sort((a, b) => a.distance - b.distance);
  }

  linesAt(nearby: NearbyStop[]): NearbyLine[] {
    const byLine = new Map<number, NearbyLine>();
    for (const { stop, distance: d } of nearby) {
      for (const pi of stop[4]) {
        const pattern = this.index.patterns[pi];
        const li = pattern[1];
        let entry = byLine.get(li);
        if (!entry) {
          entry = { line: this.index.lines[li], patterns: [], nearest: d, stops: 0 };
          byLine.set(li, entry);
        }
        if (!entry.patterns.includes(pattern)) entry.patterns.push(pattern);
        entry.nearest = Math.min(entry.nearest, d);
        entry.stops++;
      }
    }
    return [...byLine.values()].sort(
      (a, b) => a.nearest - b.nearest || a.line.id.localeCompare(b.line.id, "pt", { numeric: true }),
    );
  }

  linesOfStop(stop: Stop): Line[] {
    const seen = new Set<number>();
    for (const pi of stop[4]) seen.add(this.index.patterns[pi][1]);
    return [...seen].map((li) => this.index.lines[li]);
  }

  async shape(line: Line, patternId: string): Promise<LngLat[] | null> {
    let p = this.shapeCache.get(line.file);
    if (!p) {
      p = fetch(`${base}data/${this.index.feed}/shapes/${line.file}.json`).then((r) => r.json());
      this.shapeCache.set(line.file, p);
    }
    const encoded = (await p)[patternId];
    return encoded ? decodePolyline(encoded) : null;
  }
}
