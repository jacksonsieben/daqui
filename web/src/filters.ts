/**
 * Filtros de tempo: horário (janela) e duração da viagem. Funcionam juntos.
 *
 * Para cada padrão (sentido de uma linha) que para no raio, escolhe-se a
 * paragem de embarque (a mais próxima do ponto) e:
 *  - horário: conta as viagens que passam nessa paragem dentro da janela;
 *  - duração: "sair" → paragens a jusante com tempo de viagem no intervalo;
 *             "chegar" → paragens a montante de onde se chega no intervalo.
 */

export type Day = "u" | "s" | "d";
export type Direction = "out" | "in";

export const DAYS: Record<Day, string> = { u: "Dia útil", s: "Sábado", d: "Domingo" };

export interface TimeFilter {
  dir: Direction;
  day: Day;
  /** minutos desde as 00:00; fim < início = atravessa a meia-noite */
  window: [number, number] | null;
  /** minutos */
  duration: [number, number] | null;
}

/** [stopId, minutos desde a 1.ª paragem, índice do vértice no traçado] */
export type PatternStop = [string, number, number];

/** minutos desde a 1.ª paragem servida, por posição de `s`; null = não para */
export type Profile = (number | null)[];

export interface PatternTimes {
  s: PatternStop[];
  /** perfis de tempo (viagens a ≤ 2 min umas das outras partilham um) */
  p: Profile[];
  /** partidas por perfil: d[dia][perfil] = [minutos desde as 00:00] */
  d: Partial<Record<Day, number[][]>>;
}

export interface PatternResult {
  /** viagens na janela (ou no dia, sem janela) */
  trips: number;
  /** troço desenhado, em índices de vértices do traçado:
   *  ride = de/para a paragem de embarque até ao início da zona alcançada;
   *  reach = zona dentro do intervalo de duração */
  ride?: [number, number];
  reach?: [number, number];
}

export function filterActive(f: TimeFilter): boolean {
  return !!(f.window || f.duration);
}

function inWindow(t: number, [a, b]: [number, number]): boolean {
  const m = ((t % 1440) + 1440) % 1440;
  return a <= b ? m >= a && m <= b : m >= a || m <= b;
}

/**
 * Avalia um padrão. `near` = paragens dentro do raio (id → distância ao ponto).
 * Devolve null se o padrão não passa nos filtros.
 */
export function evaluate(pt: PatternTimes | undefined, near: Map<string, number>, f: TimeFilter): PatternResult | null {
  if (!pt) return null;

  // embarque: a paragem do padrão mais próxima do ponto (primeira ocorrência)
  let k = -1;
  let best = Infinity;
  pt.s.forEach(([id], i) => {
    const d = near.get(id);
    if (d !== undefined && d < best) {
      best = d;
      k = i;
    }
  });
  if (k < 0) return null;

  const deps = pt.d[f.day] ?? [];

  // perfis que param no embarque e têm viagens (na janela, se houver)
  let trips = 0;
  const live: Profile[] = [];
  pt.p.forEach((prof, c) => {
    const offK = prof[k];
    const ds = deps[c] ?? [];
    if (offK === null || !ds.length) return;
    const n = f.window ? ds.filter((t) => inWindow(t + offK, f.window!)).length : ds.length;
    if (n) {
      trips += n;
      live.push(prof);
    }
  });
  if (!trips) return null; // não circula neste dia / janela

  if (!f.duration) return { trips };

  // paragens com tempo no intervalo em pelo menos um desses perfis
  // (um semidireto e um "para em todas" chegam a sítios diferentes)
  const [dmin, dmax] = f.duration;
  const idx = pt.s.map((s) => s[2]);
  let lo = Infinity;
  let hi = -Infinity;
  for (const prof of live) {
    const offK = prof[k]!;
    const step = f.dir === "out" ? 1 : -1;
    for (let j = k + step; j >= 0 && j < pt.s.length; j += step) {
      const o = prof[j];
      if (o === null) continue;
      const dt = f.dir === "out" ? o - offK : offK - o;
      if (dt > dmax) break;
      if (dt >= dmin) {
        lo = Math.min(lo, j);
        hi = Math.max(hi, j);
      }
    }
  }
  if (lo > hi) return null;
  return f.dir === "out"
    ? { trips, ride: [idx[k], idx[lo]], reach: [idx[lo], idx[hi]] }
    : { trips, reach: [idx[lo], idx[hi]], ride: [idx[hi], idx[k]] };
}

export function formatClock(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

export function parseClock(s: string): number | null {
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** "12 partidas · ~5 min" para a lista */
export function describe(trips: number, f: TimeFilter): string {
  const what = f.dir === "out" ? "partidas" : "chegadas";
  if (!f.window) return `${trips} viagens/dia`;
  const [a, b] = f.window;
  const span = (b - a + 1440) % 1440 || 1440;
  const every = trips > 1 ? ` · a cada ~${Math.max(1, Math.round(span / trips))} min` : "";
  return `${trips} ${trips === 1 ? what.slice(0, -1) : what}${every}`;
}
