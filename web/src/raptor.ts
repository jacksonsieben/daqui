/**
 * Transbordos com horários: RAPTOR (Delling, Pajor & Werneck, 2012).
 *
 * Cada ronda é um nível: na ronda r percorrem-se os padrões que passam em
 * paragens melhoradas na ronda r-1, apanhando a primeira viagem possível;
 * depois relaxam-se os percursos a pé entre paragens próximas.
 *
 * Cada perfil de tempo de um padrão (viagens com os mesmos tempos e
 * paragens, a ≤ 2 min) é um percurso RAPTOR à parte.
 *
 * Simplificações:
 *  - a janela horária é amostrada (a cada ~step min) e cada paragem guarda a
 *    menor duração entre amostras (duração = chegada − hora de saída do ponto);
 *  - "chegar aqui" corre o mesmo algoritmo sobre a rede invertida no tempo.
 */

import type { Feed, Line, NearbyLine, NearbyStop } from "./data";
import { type DepthLine, type ReachedStop, type Via, RAIL_MODES, loadNetwork } from "./depth";
import type { Day, Direction } from "./filters";
import { distance } from "./geo";

export const WALK_M_PER_MIN = 80; // ~4,8 km/h
export const MIN_TRANSFER = 1; // minutos para mudar de veículo
const INF = 1e9;

export interface TimedOptions {
  levels: number;
  walk: number;
  railOnly: boolean[];
  modes: Set<number>;
  dir: Direction;
  day: Day;
  window: [number, number];
  duration: [number, number] | null;
}

interface GPattern {
  feed: Feed;
  /** índice em feed.index.patterns */
  pi: number;
  line: Line;
  key: string;
  /** paragens (ids globais) na ordem de percurso desta rede (invertida em "chegar") */
  stops: Int32Array;
  /** minutos desde a 1.ª paragem, não decrescente */
  off: Int32Array;
  /** partidas ordenadas */
  starts: Float64Array;
  /** posição k → posição na ordem original do padrão */
  orig: (k: number) => number;
}

interface Net {
  patterns: GPattern[];
  /** paragem global → [(padrão, posição)] */
  byStop: Array<Array<[number, number]>>;
  /** paragem global → (feed, índice local) */
  stopFeed: Feed[];
  stopIdx: Int32Array;
  lat: Float64Array;
  lon: Float64Array;
  offsetOf: Map<string, number>;
}

const nets = new Map<string, Promise<Net>>();
const footCache = new Map<string, Array<Array<[number, number]>>>();

/** dep-<dia>.json: por padrão, partidas de cada perfil */
async function loadDeps(feed: Feed, day: Day): Promise<number[][][]> {
  const r = await fetch(`${import.meta.env.BASE_URL}data/${feed.id}/dep-${day}.json`);
  return r.ok ? r.json() : [];
}

/** Rede global (todas as operadoras) para um dia e sentido. */
function getNet(feeds: Feed[], day: Day, dir: Direction): Promise<Net> {
  const id = `${feeds.map((f) => f.id).join(",")}|${day}|${dir}`;
  let p = nets.get(id);
  if (!p) {
    p = build(feeds, day, dir);
    nets.set(id, p);
  }
  return p;
}

async function build(feeds: Feed[], day: Day, dir: Direction): Promise<Net> {
  const data = await Promise.all(feeds.map(async (f) => [await loadNetwork(f), await loadDeps(f, day)] as const));

  const offsetOf = new Map<string, number>();
  let total = 0;
  for (const f of feeds) {
    offsetOf.set(f.id, total);
    total += f.index.stops.length;
  }
  const stopFeed: Feed[] = new Array(total);
  const stopIdx = new Int32Array(total);
  const lat = new Float64Array(total);
  const lon = new Float64Array(total);
  for (const f of feeds) {
    const o = offsetOf.get(f.id)!;
    f.index.stops.forEach((s, i) => {
      stopFeed[o + i] = f;
      stopIdx[o + i] = i;
      lat[o + i] = s[2];
      lon[o + i] = s[3];
    });
  }

  const reverse = dir === "in";
  const patterns: GPattern[] = [];
  feeds.forEach((f, fi) => {
    const [network, deps] = data[fi];
    const o = offsetOf.get(f.id)!;
    // cada perfil de tempo é um percurso à parte, só com as paragens onde
    // essas viagens param de facto (um semidireto não serve as do meio)
    network.forEach(([seq, , , profs], pi) => {
      const byProfile = deps[pi] ?? [];
      const line = f.index.lines[f.index.patterns[pi][1]];
      profs.forEach((prof, c) => {
        const starts = byProfile[c] ?? [];
        const ks = prof.flatMap((x, k) => (x === null ? [] : [k]));
        const n = ks.length;
        if (n < 2 || !starts.length) return;
        const g: GPattern = {
          feed: f,
          pi,
          line,
          key: f.lineKey(line),
          stops: new Int32Array(n),
          off: new Int32Array(n),
          starts: new Float64Array(starts.length),
          orig: reverse ? (k) => ks[n - 1 - k] : (k) => ks[k],
        };
        if (!reverse) {
          ks.forEach((k, i) => ((g.stops[i] = o + seq[k]), (g.off[i] = prof[k]!)));
          g.starts.set(starts);
        } else {
          // tempo invertido: t' = −t; posições invertidas; volta a começar em 0
          const last = prof[ks[n - 1]]!;
          for (let i = 0; i < n; i++) {
            const k = ks[n - 1 - i];
            g.stops[i] = o + seq[k];
            g.off[i] = last - prof[k]!;
          }
          g.starts.set(starts.map((x) => -(x + last)).sort((x, y) => x - y));
        }
        patterns.push(g);
      });
    });
  });

  const byStop: Array<Array<[number, number]>> = Array.from({ length: total }, () => []);
  patterns.forEach((g, gi) => g.stops.forEach((s, k) => byStop[s].push([gi, k])));

  return { patterns, byStop, stopFeed, stopIdx, lat, lon, offsetOf };
}

/** vizinhos a pé (paragem → [(paragem, minutos)]) até `walk` metros */
function footpaths(net: Net, walk: number): Array<Array<[number, number]>> {
  const id = `${net.lat.length}|${walk}`;
  const hit = footCache.get(id);
  if (hit) return hit;
  const cell = walk / 111_320;
  const cellLon = walk / (111_320 * Math.cos((38.7 * Math.PI) / 180));
  const grid = new Map<string, number[]>();
  for (let s = 0; s < net.lat.length; s++) {
    const k = `${Math.floor(net.lat[s] / cell)},${Math.floor(net.lon[s] / cellLon)}`;
    let c = grid.get(k);
    if (!c) grid.set(k, (c = []));
    c.push(s);
  }
  const out: Array<Array<[number, number]>> = Array.from({ length: net.lat.length }, () => []);
  for (let s = 0; s < net.lat.length; s++) {
    const ci = Math.floor(net.lat[s] / cell);
    const cj = Math.floor(net.lon[s] / cellLon);
    for (let i = ci - 1; i <= ci + 1; i++)
      for (let j = cj - 1; j <= cj + 1; j++)
        for (const t of grid.get(`${i},${j}`) ?? []) {
          if (t === s) continue;
          const d = distance(net.lat[s], net.lon[s], net.lat[t], net.lon[t]);
          if (d <= walk) out[s].push([t, d / WALK_M_PER_MIN]);
        }
  }
  footCache.set(id, out);
  return out;
}

/** primeira partida ≥ t (busca binária); NaN se não houver.
 *  (Em "chegar" os tempos são negativos, por isso não se pode usar −1.) */
function firstStart(starts: Float64Array, t: number): number {
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo < starts.length ? starts[lo] : NaN;
}

type Parent = { ride: number; board: number } | { walkFrom: number; dist: number } | null;

interface PatternUse {
  round: number;
  /** posições (ordem desta rede) de embarque e da paragem mais distante melhorada */
  board: number;
  last: number;
  via?: Via;
  /** minutos desde a saída do ponto até ao embarque */
  boardAt: number;
}

export async function exploreTimed(
  feeds: Feed[],
  level1: NearbyLine[],
  nearby: NearbyStop[],
  opt: TimedOptions,
): Promise<{ lines: DepthLine[]; stops: ReachedStop[] }> {
  const net = await getNet(feeds, opt.day, opt.dir);
  const foot = footpaths(net, opt.walk);
  const reverse = opt.dir === "in";
  const N = net.lat.length;
  const K = opt.levels;
  const horizon = opt.duration ? opt.duration[1] : 120;

  // amostras da janela (fim < início = atravessa a meia-noite)
  let [wa, wb] = opt.window;
  if (wb < wa) wb += 1440;
  const step = Math.max(2, Math.round((wb - wa) / 8));
  const samples: number[] = [];
  for (let t = wa; t <= wb; t += step) samples.push(t);

  const sources = nearby.map(({ feed, stop, distance: d }) => [
    net.offsetOf.get(feed.id)! + feed.index.stops.indexOf(stop),
    d / WALK_M_PER_MIN,
  ]);

  const allowed = (g: GPattern, r: number) =>
    opt.modes.has(g.line.type) && (!opt.railOnly[r] || RAIL_MODES.has(g.line.type));

  const bestDur = new Float64Array(N).fill(INF);
  const bestRound = new Int8Array(N);
  const uses = new Map<number, PatternUse>(); // padrão global → uso no nível mais baixo
  const stopLines = new Map<number, Set<string>>(); // paragem → linhas que a servem a tempo

  const arr: Float64Array[] = Array.from({ length: K + 1 }, () => new Float64Array(N));
  const parent: Parent[][] = Array.from({ length: K + 1 }, () => new Array(N));

  for (const T of samples) {
    const t0 = reverse ? -T : T;
    const limit = t0 + horizon;
    for (let r = 0; r <= K; r++) {
      arr[r].fill(INF);
      parent[r].fill(null);
    }
    const best = new Float64Array(N).fill(INF);
    let marked = new Set<number>();
    for (const [s, w] of sources) {
      const t = t0 + w;
      if (t < arr[0][s]) {
        arr[0][s] = best[s] = t;
        marked.add(s);
      }
    }

    for (let r = 1; r <= K; r++) {
      // padrões a percorrer, a partir da primeira paragem marcada
      const queue = new Map<number, number>();
      for (const s of marked)
        for (const [gi, k] of net.byStop[s]) {
          if (!allowed(net.patterns[gi], r)) continue;
          const q = queue.get(gi);
          if (q === undefined || k < q) queue.set(gi, k);
        }
      const next = new Set<number>();
      const prev = arr[r - 1];
      const cur = arr[r];
      // a ronda r começa com o que já se alcançava com menos transbordos
      cur.set(prev);
      for (let s = 0; s < N; s++) parent[r][s] = parent[r - 1][s];
      for (const [gi, q] of queue) {
        const g = net.patterns[gi];
        let trip = NaN; // partida da viagem apanhada (NaN = ainda nenhuma)
        let boardK = -1;
        for (let k = q; k < g.stops.length; k++) {
          const s = g.stops[k];
          if (!Number.isNaN(trip)) {
            const t = trip + g.off[k];
            if (t <= limit) {
              let ls = stopLines.get(s);
              if (!ls) stopLines.set(s, (ls = new Set()));
              ls.add(g.key);
            }
            if (t <= limit && t < best[s]) {
              cur[s] = best[s] = t;
              parent[r][s] = { ride: gi, board: boardK };
              next.add(s);
              const u = uses.get(gi);
              const dur = t - t0;
              if (!u || r < u.round) {
                const via = r > 1 ? viaOf(net, parent[r - 1], g.stops[boardK], r - 1) : undefined;
                uses.set(gi, { round: r, board: boardK, last: k, via, boardAt: trip + g.off[boardK] - t0 });
              } else if (u.round === r) {
                u.board = Math.min(u.board, boardK);
                u.last = Math.max(u.last, k);
              }
              if (dur < bestDur[s]) {
                bestDur[s] = dur;
                bestRound[s] = r;
              }
            }
          }
          // posso apanhar uma viagem mais cedo aqui?
          const ready = prev[s] + (r > 1 ? MIN_TRANSFER : 0);
          if (ready < INF && (Number.isNaN(trip) || ready <= trip + g.off[k])) {
            const st = firstStart(g.starts, ready - g.off[k]);
            if (!Number.isNaN(st) && (Number.isNaN(trip) || st < trip)) {
              trip = st;
              boardK = k;
            }
          }
        }
      }
      // a pé entre paragens próximas
      for (const s of [...next]) {
        for (const [t, mins] of foot[s]) {
          const ta = cur[s] + mins;
          if (ta <= limit && ta < best[t]) {
            cur[t] = best[t] = ta;
            parent[r][t] = { walkFrom: s, dist: Math.round(mins * WALK_M_PER_MIN) };
            next.add(t);
            const dur = ta - t0;
            if (dur < bestDur[t]) {
              bestDur[t] = dur;
              bestRound[t] = r;
            }
          }
        }
      }
      marked = next;
      if (!marked.size) break;
    }
  }

  // ---- resultado: linhas dos níveis 2+ (as do nível 1 vêm dos filtros da fase 4)
  const level1Keys = new Set(level1.map((n) => n.key));
  const [dmin, dmax] = opt.duration ?? [0, horizon];
  const byLine = new Map<string, DepthLine>();
  const sorted = [...uses.entries()].sort((a, b) => a[1].round - b[1].round);
  for (const [gi, u] of sorted) {
    if (u.round < 2) continue;
    const g = net.patterns[gi];
    if (level1Keys.has(g.key)) continue;
    const prevLevel = byLine.get(g.key);
    if (prevLevel && prevLevel.level < u.round) continue;

    // troço alcançado e, dentro dele, a parte com duração no intervalo
    let ra = -1;
    let rb = -1;
    for (let k = u.board; k <= u.last; k++) {
      const d = bestDur[g.stops[k]];
      if (d >= dmin && d <= dmax) {
        if (ra < 0) ra = k;
        rb = k;
      }
    }
    if (opt.duration && ra < 0) continue;

    const toOrig = (a: number, b: number): [number, number] => {
      const x = g.orig(a);
      const y = g.orig(b);
      return x <= y ? [x, y] : [y, x];
    };
    let dl = prevLevel;
    if (!dl) {
      dl = { level: u.round, key: g.key, feed: g.feed, line: g.line, spans: new Map(), via: u.via, boardAt: u.boardAt };
      byLine.set(g.key, dl);
    }
    merge(dl.spans, g.pi, toOrig(u.board, u.last));
    if (ra >= 0) merge((dl.reach ??= new Map()), g.pi, toOrig(ra, rb));
    dl.boardAt = Math.min(dl.boardAt ?? INF, u.boardAt);
  }

  const stops: ReachedStop[] = [];
  for (let s = 0; s < N; s++) {
    if (bestDur[s] >= INF || bestDur[s] > dmax) continue;
    stops.push({
      feed: net.stopFeed[s],
      stop: net.stopIdx[s],
      level: bestRound[s],
      dur: bestDur[s],
      lines: stopLines.get(s) ?? new Set(),
    });
  }
  return { lines: [...byLine.values()], stops };
}

/** junta troços do mesmo padrão vindos de perfis diferentes */
function merge(m: Map<number, [number, number]>, pi: number, [a, b]: [number, number]) {
  const cur = m.get(pi);
  m.set(pi, cur ? [Math.min(cur[0], a), Math.max(cur[1], b)] : [a, b]);
}

/** de onde se vem quando se embarca na paragem s depois da ronda r */
function viaOf(net: Net, par: Parent[], s: number, _r: number): Via | undefined {
  const p = par[s];
  if (!p) return undefined;
  if ("ride" in p) {
    const g = net.patterns[p.ride];
    return { from: g.key, stop: net.stopFeed[s].index.stops[net.stopIdx[s]][1], walk: 0 };
  }
  const q = par[p.walkFrom];
  if (q && "ride" in q) {
    const g = net.patterns[q.ride];
    const f = p.walkFrom;
    return { from: g.key, stop: net.stopFeed[f].index.stops[net.stopIdx[f]][1], walk: p.dist };
  }
  return undefined;
}
