/**
 * Pesquisa de moradas com o Nominatim (OpenStreetMap).
 *
 * Os termos de uso do Nominatim proíbem autocomplete: só pesquisamos quando a
 * pessoa submete (Enter ou botão), no máximo um pedido de cada vez.
 * https://operations.osmfoundation.org/policies/nominatim/
 */

export interface Place {
  lat: number;
  lon: number;
  label: string;
  detail: string;
}

// Área Metropolitana de Lisboa (oeste, norte, este, sul)
const VIEWBOX = "-9.55,39.15,-8.6,38.35";

interface NominatimResult {
  lat: string;
  lon: string;
  name: string;
  display_name: string;
  address: Record<string, string>;
}

let inflight: AbortController | null = null;

export async function searchPlaces(query: string): Promise<Place[]> {
  inflight?.abort();
  inflight = new AbortController();
  const params = new URLSearchParams({
    q: query,
    format: "jsonv2",
    addressdetails: "1",
    limit: "6",
    countrycodes: "pt",
    viewbox: VIEWBOX,
    bounded: "1",
    "accept-language": "pt",
  });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { signal: inflight.signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data: NominatimResult[] = await res.json();
  // Uma rua comprida vem em vários troços (um por bairro): fica só o primeiro.
  const seen = new Set<string>();
  return data.filter((r) => {
    const a = r.address;
    const isStreet = !a.house_number && !!a.road && r.name === a.road;
    const key = isStreet ? `${a.road}|${a.city || a.town || a.municipality}` : r.display_name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(toPlace);
}

function toPlace(r: NominatimResult): Place {
  const a = r.address;
  const street = [a.road, a.house_number].filter(Boolean).join(" ");
  const label = r.name || street || r.display_name.split(",")[0];
  const area = a.neighbourhood || a.quarter || a.suburb || a.city_district || a.village || a.town;
  const city = a.city || a.town || a.municipality;
  const detail = [label !== street ? street : "", area, city !== area ? city : ""].filter(Boolean).join(", ");
  return { lat: Number(r.lat), lon: Number(r.lon), label, detail };
}
