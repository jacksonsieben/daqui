/**
 * Isócronas (área alcançável em X minutos) via openrouteservice / HeiGIT.
 *
 * A chave vem de VITE_ORS_KEY no build. A quota gratuita (500 pedidos/dia) é
 * partilhada por todos os visitantes, por isso cada resultado fica guardado
 * no browser durante 7 dias.
 */

export type Profile = "walk" | "bike" | "ebike" | "car";

export const PROFILES: Record<Profile, { label: string; ors: string; color: string }> = {
  walk: { label: "A pé", ors: "foot-walking", color: "#7B61FF" },
  bike: { label: "Bicicleta", ors: "cycling-regular", color: "#16A34A" },
  // não há perfil de trotinete; a bicicleta elétrica é a aproximação mais próxima
  ebike: { label: "Trotinete", ors: "cycling-electric", color: "#0891B2" },
  car: { label: "Carro", ors: "driving-car", color: "#DC2626" },
};

/** minutos, do maior para o menor (ordem de desenho) */
export const MINUTES = [30, 20, 10];

const KEY = import.meta.env.VITE_ORS_KEY as string | undefined;
const URL = "https://api.heigit.org/openrouteservice/v2/isochrones";
const TTL = 7 * 24 * 3600 * 1000;

export const isochronesAvailable = !!KEY;

export class QuotaError extends Error {}

const memory = new Map<string, Promise<GeoJSON.FeatureCollection>>();

export function isochrones(profile: Profile, lat: number, lon: number): Promise<GeoJSON.FeatureCollection> {
  // ~10 m: pontos praticamente iguais partilham o resultado
  const id = `daqui:iso:${profile}:${lat.toFixed(4)},${lon.toFixed(4)}`;
  let p = memory.get(id);
  if (!p) {
    p = load(id, profile, lat, lon);
    memory.set(id, p);
    p.catch(() => memory.delete(id));
  }
  return p;
}

async function load(id: string, profile: Profile, lat: number, lon: number): Promise<GeoJSON.FeatureCollection> {
  const cached = readCache(id);
  if (cached) return cached;

  const res = await fetch(`${URL}/${PROFILES[profile].ors}`, {
    method: "POST",
    headers: { Authorization: KEY!, "Content-Type": "application/json" },
    body: JSON.stringify({
      locations: [[lon, lat]],
      range: MINUTES.map((m) => m * 60),
      range_type: "time",
    }),
  });
  if (res.status === 429 || res.status === 403) throw new QuotaError(`HTTP ${res.status}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as GeoJSON.FeatureCollection;

  // value vem em segundos; maior primeiro para as áreas menores ficarem por cima
  for (const f of data.features) f.properties = { minutes: Math.round(f.properties!.value / 60) };
  data.features.sort((a, b) => b.properties!.minutes - a.properties!.minutes);

  writeCache(id, data);
  return data;
}

function readCache(id: string): GeoJSON.FeatureCollection | null {
  try {
    const raw = localStorage.getItem(id);
    if (!raw) return null;
    const { t, data } = JSON.parse(raw);
    if (Date.now() - t > TTL) {
      localStorage.removeItem(id);
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function writeCache(id: string, data: GeoJSON.FeatureCollection) {
  try {
    localStorage.setItem(id, JSON.stringify({ t: Date.now(), data }));
  } catch {
    // localStorage cheio: limpa as nossas entradas e segue sem cache
    for (const k of Object.keys(localStorage)) if (k.startsWith("daqui:iso:")) localStorage.removeItem(k);
  }
}
