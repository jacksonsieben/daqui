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

export interface PatternTimes {
  s: PatternStop[];
  d: Partial<Record<Day, number[]>>;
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
  if (!deps.length) return null; // não circula neste dia

  const offK = pt.s[k][1];
  const trips = f.window ? deps.filter((t) => inWindow(t + offK, f.window!)).length : deps.length;
  if (!trips) return null;

  if (!f.duration) return { trips };

  const [dmin, dmax] = f.duration;
  const idx = pt.s.map((s) => s[2]);
  const inRange: number[] = [];
  if (f.dir === "out") {
    for (let j = k + 1; j < pt.s.length; j++) {
      const dt = pt.s[j][1] - offK;
      if (dt > dmax) break;
      if (dt >= dmin) inRange.push(j);
    }
    if (!inRange.length) return null;
    const a = inRange[0];
    const b = inRange[inRange.length - 1];
    return { trips, ride: [idx[k], idx[a]], reach: [idx[a], idx[b]] };
  } else {
    for (let j = k - 1; j >= 0; j--) {
      const dt = offK - pt.s[j][1];
      if (dt > dmax) break;
      if (dt >= dmin) inRange.push(j);
    }
    if (!inRange.length) return null;
    const a = inRange[inRange.length - 1]; // mais longe (a montante)
    const b = inRange[0]; // mais perto
    return { trips, reach: [idx[a], idx[b]], ride: [idx[b], idx[k]] };
  }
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
