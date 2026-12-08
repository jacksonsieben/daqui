/**
 * Profundidade (transbordos), sem horários.
 *
 * Nível 1 = linhas que param no raio. Cada linha leva a paragens a jusante
 * ("sair") ou vem de paragens a montante ("chegar"). Dessas paragens, a pé até
 * `walk` metros, apanham-se as linhas do nível seguinte, e assim por diante.
 * Uma linha só aparece no primeiro nível em que é alcançada.
 */

import type { Feed, Line, NearbyLine, NearbyStop, Pattern } from "./data";
import type { Direction } from "./filters";
import { distance } from "./geo";

export const MAX_LEVELS = 3;
export const RAIL_MODES = new Set([1, 2]); // metro, comboio

export interface DepthOptions {
  levels: number;
  /** metros a pé para um transbordo */
  walk: number;
  /** por nível (índice = nível), só metro/comboio */
  railOnly: boolean[];
  modes: Set<number>;
  dir: Direction;
}

export interface Via {
  /** chave da linha do nível anterior */
  from: string;
  /** paragem onde se muda (nome) */
  stop: string;
  /** metros a pé entre as duas paragens */
  walk: number;
}

export interface DepthLine {
  level: number;
  key: string;
  feed: Feed;
  line: Line;
  /** padrão → [posição de embarque, última posição alcançada] (ordem do percurso) */
  spans: Map<number, [number, number]>;
  via?: Via;
  /** com horários: troço com duração dentro do intervalo */
  reach?: Map<number, [number, number]>;
  /** com horários: minutos desde a saída do ponto até apanhar esta linha */
  boardAt?: number;
}

export interface ReachedStop {
  feed: Feed;
  stop: number;
  level: number;
  /** com horários: minutos desde a saída do ponto (ou até chegar a ele) */
  dur?: number;
  /** linhas que servem esta paragem dentro do tempo (chaves de linha) */
  lines?: Set<string>;
}

/** network.json: por padrão, [paragens, minutos desde a 1.ª, vértice no
 *  traçado, perfis de tempo (null = não para)] */
export type NetworkPattern = [number[], number[], number[], (number | null)[][]];

const networks = new Map<string, Promise<NetworkPattern[]>>();

export function loadNetwork(feed: Feed): Promise<NetworkPattern[]> {
  let p = networks.get(feed.id);
  if (!p) {
    p = fetch(`${import.meta.env.BASE_URL}data/${feed.id}/network.json`).then((r) => r.json());
    networks.set(feed.id, p);
  }
  return p;
}

// ---------------------------------------------------------------- índice espacial

interface GStop {
  feed: Feed;
  idx: number;
  lat: number;
  lon: number;
}

class Grid {
  private cells = new Map<string, GStop[]>();
  private readonly dLat: number;
  private readonly dLon: number;

  constructor(feeds: Feed[], cellM: number) {
    this.dLat = cellM / 111_320;
    this.dLon = cellM / (111_320 * Math.cos((38.7 * Math.PI) / 180));
    for (const feed of feeds)
      feed.index.stops.forEach((s, idx) => {
        const key = this.key(s[2], s[3]);
        let c = this.cells.get(key);
        if (!c) this.cells.set(key, (c = []));
        c.push({ feed, idx, lat: s[2], lon: s[3] });
      });
  }

  private key(lat: number, lon: number) {
    return `${Math.floor(lat / this.dLat)},${Math.floor(lon / this.dLon)}`;
  }

  near(lat: number, lon: number, radius: number): { s: GStop; d: number }[] {
    const ci = Math.floor(lat / this.dLat);
    const cj = Math.floor(lon / this.dLon);
    const out: { s: GStop; d: number }[] = [];
    for (let i = ci - 1; i <= ci + 1; i++)
      for (let j = cj - 1; j <= cj + 1; j++)
        for (const s of this.cells.get(`${i},${j}`) ?? []) {
          const d = distance(lat, lon, s.lat, s.lon);
          if (d <= radius) out.push({ s, d });
        }
    return out;
  }
}

let gridCache: { feeds: Feed[]; cell: number; grid: Grid } | null = null;
function grid(feeds: Feed[], cell: number): Grid {
  if (!gridCache || gridCache.feeds !== feeds || gridCache.cell !== cell)
    gridCache = { feeds, cell, grid: new Grid(feeds, cell) };
  return gridCache.grid;
}

// ---------------------------------------------------------------- algoritmo

export async function explore(
  feeds: Feed[],
  level1: NearbyLine[],
  nearby: NearbyStop[],
  opt: DepthOptions,
): Promise<{ lines: DepthLine[]; stops: ReachedStop[] }> {
  const nets = new Map<string, NetworkPattern[]>();
  await Promise.all(feeds.map(async (f) => nets.set(f.id, await loadNetwork(f))));
  const g = grid(feeds, Math.max(opt.walk, 100));
  const out = opt.dir === "out";

  const seenLines = new Set<string>();
  const reached = new Map<string, ReachedStop>(); // "feed:idx"
  const lines: DepthLine[] = [];

  const sk = (f: Feed, i: number) => `${f.id}:${i}`;
  const patternIndex = (f: Feed, p: Pattern) => f.index.patterns.indexOf(p);

  /** paragens alcançadas por um padrão a partir da posição `pos` */
  function ride(f: Feed, pi: number, pos: number): [number, number] {
    const seq = nets.get(f.id)![pi][0];
    return out ? [pos, seq.length - 1] : [0, pos];
  }

  function markStops(dl: DepthLine, level: number, frontier: ReachedStop[]) {
    const net = nets.get(dl.feed.id)!;
    for (const [pi, [a, b]] of dl.spans)
      for (let k = a; k <= b; k++) {
        const idx = net[pi][0][k];
        const key = sk(dl.feed, idx);
        const seen = reached.get(key);
        if (seen) {
          seen.lines!.add(dl.key);
          continue;
        }
        const r = { feed: dl.feed, stop: idx, level, lines: new Set([dl.key]) };
        reached.set(key, r);
        frontier.push(r);
        viaOf.set(key, dl.key);
      }
  }
  const viaOf = new Map<string, string>(); // paragem → linha que lá chegou primeiro

  // nível 1: as linhas do raio (já filtradas por modo/horário)
  const nearIdx = new Map<string, number>();
  for (const { feed, stop, distance: d } of nearby) nearIdx.set(sk(feed, feed.index.stops.indexOf(stop)), d);
  let frontier: ReachedStop[] = [];
  for (const n of level1) {
    seenLines.add(n.key);
    const dl: DepthLine = { level: 1, key: n.key, feed: n.feed, line: n.line, spans: new Map() };
    const net = nets.get(n.feed.id)!;
    for (const p of n.patterns) {
      const pi = patternIndex(n.feed, p);
      const seq = net[pi]?.[0] ?? [];
      // embarque: a paragem do raio mais próxima do ponto
      let pos = -1;
      let best = Infinity;
      seq.forEach((idx, k) => {
        const d = nearIdx.get(sk(n.feed, idx));
        if (d !== undefined && d < best) [best, pos] = [d, k];
      });
      if (pos >= 0) dl.spans.set(pi, ride(n.feed, pi, pos));
    }
    lines.push(dl);
    markStops(dl, 1, frontier);
  }

  // níveis seguintes
  for (let level = 2; level <= opt.levels; level++) {
    const railOnly = opt.railOnly[level] ?? false;
    // melhor embarque por (feed, padrão): o que deixa ir mais longe
    const boards = new Map<string, { feed: Feed; pi: number; pos: number; via: Via }>();
    for (const r of frontier) {
      const s = r.feed.index.stops[r.stop];
      for (const { s: n, d } of g.near(s[2], s[3], opt.walk)) {
        const stop = n.feed.index.stops[n.idx];
        for (const pi of stop[4]) {
          const line = n.feed.index.lines[n.feed.index.patterns[pi][1]];
          const key = n.feed.lineKey(line);
          if (seenLines.has(key)) continue;
          if (!opt.modes.has(line.type)) continue;
          if (railOnly && !RAIL_MODES.has(line.type)) continue;
          const seq = nets.get(n.feed.id)![pi]?.[0];
          if (!seq) continue;
          const pos = out ? seq.indexOf(n.idx) : seq.lastIndexOf(n.idx);
          if (pos < 0) continue;
          const bk = `${n.feed.id}:${pi}`;
          const cur = boards.get(bk);
          if (!cur || (out ? pos < cur.pos : pos > cur.pos))
            boards.set(bk, {
              feed: n.feed,
              pi,
              pos,
              via: { from: viaOf.get(sk(r.feed, r.stop))!, stop: s[1], walk: Math.round(d) },
            });
        }
      }
    }

    const byLine = new Map<string, DepthLine>();
    for (const { feed, pi, pos, via } of boards.values()) {
      const line = feed.index.lines[feed.index.patterns[pi][1]];
      const key = feed.lineKey(line);
      let dl = byLine.get(key);
      if (!dl) byLine.set(key, (dl = { level, key, feed, line, spans: new Map(), via }));
      dl.spans.set(pi, ride(feed, pi, pos));
    }

    frontier = [];
    for (const dl of byLine.values()) {
      seenLines.add(dl.key);
      lines.push(dl);
      markStops(dl, level, frontier);
    }
    if (!frontier.length) break;
  }

  return { lines, stops: [...reached.values()] };
}

/** vértices do traçado correspondentes a um troço [a, b] de posições */
export function spanVertices(net: NetworkPattern, [a, b]: [number, number]): [number, number] {
  const v = net[2];
  return [v[a] ?? 0, v[b] ?? v[v.length - 1] ?? 0];
}
