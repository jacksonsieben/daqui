/**
 * Área para viver: grelha de ~100 m à volta das paragens alcançadas.
 *
 * Cada quadrado a ≤ `walk` m (em linha reta) de uma paragem alcançada recebe:
 *  - dur: menor tempo total = tempo da paragem + caminhada até casa;
 *  - n:   número de linhas diferentes que o servem (opções);
 *  - score 0–1 = média geométrica de "rapidez" e "opções" (só opções se não
 *    houver horários).
 * Quadrados vizinhos na mesma linha e classe juntam-se num retângulo.
 */

import type { Feature, FeatureCollection, Polygon } from "geojson";
import type { ReachedStop } from "./depth";
import { WALK_M_PER_MIN } from "./raptor";

const CELL = 100; // metros
const M_LAT = 111_320;
const M_LON = M_LAT * Math.cos((38.7 * Math.PI) / 180);
const D_LAT = CELL / M_LAT;
const D_LON = CELL / M_LON;
/** linhas a partir das quais as "opções" contam como máximas */
const FULL_OPTIONS = 8;
export const CLASSES = 5;

export interface AreaOptions {
  /** metros a pé entre casa e a paragem */
  walk: number;
  /** minutos máximos de porta a porta (null = sem horários) */
  maxDur: number | null;
}

export interface AreaResult {
  geojson: FeatureCollection<Polygon>;
  cells: number;
  km2: number;
  best: number | null;
}

interface Cell {
  dur: number;
  lines: Set<number>;
}

export function buildArea(stops: ReachedStop[], opt: AreaOptions): AreaResult {
  const lineId = new Map<string, number>();
  const cells = new Map<number, Cell>(); // i * 1e6 + j
  const R = Math.ceil(opt.walk / CELL);

  for (const st of stops) {
    if (!st.lines?.size) continue; // só lá se chega a pé: as caminhadas já contam aqui
    const s = st.feed.index.stops[st.stop];
    const lat = s[2];
    const lon = s[3];
    const ids = [...st.lines].map((k) => {
      let id = lineId.get(k);
      if (id === undefined) lineId.set(k, (id = lineId.size));
      return id;
    });
    const ci = Math.floor(lat / D_LAT);
    const cj = Math.floor(lon / D_LON);
    for (let i = ci - R; i <= ci + R; i++)
      for (let j = cj - R; j <= cj + R; j++) {
        const dy = ((i + 0.5) * D_LAT - lat) * M_LAT;
        const dx = ((j + 0.5) * D_LON - lon) * M_LON;
        const d = Math.hypot(dx, dy);
        if (d > opt.walk) continue;
        const dur = (st.dur ?? 0) + d / WALK_M_PER_MIN;
        if (opt.maxDur !== null && dur > opt.maxDur) continue;
        const key = i * 1e6 + j;
        let c = cells.get(key);
        if (!c) cells.set(key, (c = { dur, lines: new Set() }));
        else c.dur = Math.min(c.dur, dur);
        for (const id of ids) c.lines.add(id);
      }
  }

  const score = (c: Cell) => {
    const o = Math.min(1, Math.log2(1 + c.lines.size) / Math.log2(1 + FULL_OPTIONS));
    if (opt.maxDur === null) return o;
    const t = Math.max(0.05, 1 - c.dur / opt.maxDur);
    return Math.sqrt(o * t);
  };

  // linhas da grelha → retângulos da mesma classe
  const rows = new Map<number, Array<[number, Cell, number]>>();
  let best: number | null = null;
  for (const [key, c] of cells) {
    const i = Math.round(key / 1e6);
    const j = key - i * 1e6;
    const cls = Math.min(CLASSES - 1, Math.floor(score(c) * CLASSES));
    let r = rows.get(i);
    if (!r) rows.set(i, (r = []));
    r.push([j, c, cls]);
    if (opt.maxDur !== null) best = Math.min(best ?? Infinity, c.dur);
  }
  const features: Feature<Polygon>[] = [];
  for (const [i, r] of rows) {
    r.sort((a, b) => a[0] - b[0]);
    let k = 0;
    while (k < r.length) {
      const [j0, c0, cls] = r[k];
      let j1 = j0;
      let dur = c0.dur;
      let n = c0.lines.size;
      while (k + 1 < r.length && r[k + 1][0] === j1 + 1 && r[k + 1][2] === cls) {
        k++;
        j1++;
        dur = Math.min(dur, r[k][1].dur);
        n = Math.max(n, r[k][1].lines.size);
      }
      k++;
      const [y0, y1] = [i * D_LAT, (i + 1) * D_LAT];
      const [x0, x1] = [j0 * D_LON, (j1 + 1) * D_LON];
      const ring = [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0, y0],
      ].map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]);
      features.push({
        type: "Feature",
        geometry: { type: "Polygon", coordinates: [ring] },
        properties: {
          c: cls,
          ...(opt.maxDur !== null ? { min: Math.round(dur) } : {}),
          linhas: n,
        },
      });
    }
  }

  return {
    geojson: { type: "FeatureCollection", features },
    cells: cells.size,
    km2: (cells.size * CELL * CELL) / 1e6,
    best,
  };
}
