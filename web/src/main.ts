import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// O MapLibre 6 procura o worker ao lado do seu próprio .mjs, o que deixa de
// existir depois do bundling; damos-lhe o URL explicitamente.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "./style.css";

import { MODES, Network, type Feed, type Line, type NearbyLine, type NearbyStop } from "./data";
import {
  DAYS,
  describe,
  evaluate,
  filterActive,
  formatClock,
  parseClock,
  type Day,
  type Direction,
  type PatternResult,
  type TimeFilter,
} from "./filters";
import { MAX_LEVELS, explore, loadNetwork, spanVertices, type DepthLine, type ReachedStop } from "./depth";
import { circle, type LngLat } from "./geo";
import { CLASSES, buildArea, type AreaResult } from "./area";
import { MIN_TRANSFER, WALK_M_PER_MIN, exploreTimed } from "./raptor";
import { searchPlaces, type Place } from "./search";
import { MINUTES, PROFILES, QuotaError, isochrones, isochronesAvailable, type Profile } from "./isochrones";

// Ponto de demonstração quando não há nada no URL: Sete Rios, onde se cruzam
// Metro, Fertagus, CP (Sintra), Carris e Carris Metropolitana.
const DEFAULT = { lat: 38.7418, lon: -9.1666, r: 500 };

interface State {
  lat: number;
  lon: number;
  radius: number;
  modes: Set<number>;
  /** isócronas: perfil ativo ou null */
  reach: Profile | null;
  /** filtros de tempo */
  dir: Direction;
  day: Day;
  window: [number, number] | null;
  duration: [number, number] | null;
  /** profundidade: níveis (1 = só diretas), metros a pé, níveis só metro/comboio, vista */
  levels: number;
  walk: number;
  railOnly: Set<number>;
  view: "lines" | "stops" | "area";
  /** vista área: metros a pé entre casa e a paragem */
  homeWalk: number;
  focus: string | null;
  hover: string | null;
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const radiusInput = $<HTMLInputElement>("#radius");
const radiusValue = $<HTMLOutputElement>("#radius-value");
const modesEl = $("#modes");
const summaryEl = $("#summary");
const linesEl = $<HTMLUListElement>("#lines");
const searchForm = $<HTMLFormElement>("#search");
const searchInput = $<HTMLInputElement>("#search-input");
const searchResults = $<HTMLUListElement>("#search-results");
const reachEl = $("#reach");
const filtersEl = $<HTMLDetailsElement>("#filters");
const winOn = $<HTMLInputElement>("#win-on");
const winFrom = $<HTMLInputElement>("#win-from");
const winTo = $<HTMLInputElement>("#win-to");
const durOn = $<HTMLInputElement>("#dur-on");
const durMin = $<HTMLInputElement>("#dur-min");
const durMax = $<HTMLInputElement>("#dur-max");
const depthEl = $<HTMLDetailsElement>("#depth");
const walkInput = $<HTMLInputElement>("#walk");
const walkValue = $<HTMLOutputElement>("#walk-value");
const homeInput = $<HTMLInputElement>("#home-walk");
const homeValue = $<HTMLOutputElement>("#home-walk-value");
let lastArea: AreaResult | null = null;
const AREA_COLOR = "#4F46E5";
const profilesEl = $("#profiles");
const reachStatus = $("#reach-status");

const state: State = {
  lat: DEFAULT.lat,
  lon: DEFAULT.lon,
  radius: DEFAULT.r,
  modes: new Set(Object.keys(MODES).map(Number)),
  reach: null,
  dir: "out",
  day: todayType(),
  window: null,
  duration: null,
  levels: 1,
  walk: 300,
  railOnly: new Set(),
  view: "lines",
  homeWalk: 500,
  focus: null,
  hover: null,
  ...readHash(),
};
let network: Network | undefined;
let nearbyLines: NearbyLine[] = [];
let renderToken = 0;
/** linhas dos níveis 2+ (as do nível 1 estão em nearbyLines) e paragens alcançadas */
let depthLines: DepthLine[] = [];
let depthStops: ReachedStop[] = [];
/** linha → linha do nível anterior de onde se vem (para realçar o caminho) */
const viaFrom = new Map<string, string>();
const LEVEL_COLORS = ["", "#111111", "#F59E0B", "#8B5CF6"];
let isoToken = 0;
/** enquadrar o mapa nos traçados no próximo render (arranque e novo ponto) */
let fitNext = true;

maplibregl.setWorkerUrl(workerUrl);

const map = new maplibregl.Map({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/positron",
  center: [state.lon, state.lat],
  zoom: 13,
  attributionControl: { compact: true },
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true } }), "top-right");

const centerMarker = new maplibregl.Marker({ draggable: true, color: "#111" })
  .setLngLat([state.lon, state.lat])
  .addTo(map);
centerMarker.on("dragend", () => {
  const { lng, lat } = centerMarker.getLngLat();
  setCenter(lat, lng);
});

const hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: "hover-popup" });
const stopPopup = new maplibregl.Popup({ maxWidth: "300px" });

// ---------------------------------------------------------------- arranque

// Os dados começam a descarregar já, em paralelo com o mapa; esperar pelo
// evento "load" (que depende dos tiles) atrasava a lista sem necessidade.
const networkPromise = Network.load();

// O painel não espera pelo mapa: aparece assim que os dados chegam.
networkPromise.then(
  (n) => {
    network = n;
    renderModes();
    renderAttribution();
    update();
    if (mapReady) onMapAndData();
  },
  (e) => (summaryEl.textContent = `Erro a carregar os dados: ${(e as Error).message}`),
);

// As camadas entram quando o estilo está pronto, sem esperar pelos tiles
// (o evento "load" só dispara depois de os tiles visíveis chegarem).
let mapReady = false;
map.once("style.load", () => {
  addLayers();
  mapReady = true;
  void updateIsochrones();
  if (network) onMapAndData();
});

function onMapAndData() {
  (map.getSource("all-stops") as GeoJSONSource).setData({
    type: "FeatureCollection",
    features: network!.feeds.flatMap((f) => f.index.stops.map((s) => point(s[3], s[2], {}))),
  });
  update();
}

renderProfiles();
renderFilters();
for (const b of filtersEl.querySelectorAll<HTMLButtonElement>("[data-dir]"))
  b.addEventListener("click", () => {
    state.dir = b.dataset.dir as Direction;
    renderFilters();
    update();
  });
for (const b of filtersEl.querySelectorAll<HTMLButtonElement>("[data-day]"))
  b.addEventListener("click", () => {
    state.day = b.dataset.day as Day;
    renderFilters();
    update();
  });
for (const el of [winOn, winFrom, winTo, durOn, durMin, durMax]) el.addEventListener("change", readFilterInputs);
renderDepth();
for (const b of depthEl.querySelectorAll<HTMLButtonElement>("[data-levels]"))
  b.addEventListener("click", () => {
    state.levels = Number(b.dataset.levels);
    renderDepth();
    update();
  });
for (const b of depthEl.querySelectorAll<HTMLButtonElement>("[data-view]"))
  b.addEventListener("click", () => {
    state.view = b.dataset.view as State["view"];
    renderDepth();
    update();
  });
for (const c of depthEl.querySelectorAll<HTMLInputElement>("[data-rail]"))
  c.addEventListener("change", () => {
    const lvl = Number(c.dataset.rail);
    if (c.checked) state.railOnly.add(lvl);
    else state.railOnly.delete(lvl);
    update();
  });
walkInput.addEventListener("input", () => {
  state.walk = Number(walkInput.value);
  walkValue.textContent = `${state.walk} m`;
});
walkInput.addEventListener("change", () => update());
homeInput.addEventListener("input", () => {
  state.homeWalk = Number(homeInput.value);
  homeValue.textContent = `${state.homeWalk} m`;
});
homeInput.addEventListener("change", () => update());
$("#area-export").addEventListener("click", exportArea);
radiusInput.value = String(state.radius);
radiusInput.addEventListener("input", () => {
  state.radius = Number(radiusInput.value);
  update();
});

map.on("click", (e) => {
  const hit = map.queryRenderedFeatures(e.point, { layers: ["near-stops"] })[0];
  if (hit) {
    showStopPopup(hit.properties.feed as string, hit.properties.id as string);
    return;
  }
  setCenter(e.lngLat.lat, e.lngLat.lng);
});

map.on("mousemove", "routes", (e) => {
  const key = e.features?.[0]?.properties.key as string | undefined;
  if (!key) return;
  map.getCanvas().style.cursor = "pointer";
  setHover(key);
  const n = nearbyLines.find((l) => l.key === key);
  if (n) hoverPopup.setLngLat(e.lngLat).setHTML(`${badge(n.line)} ${esc(n.line.name)}`).addTo(map);
});
map.on("mouseleave", "routes", () => {
  map.getCanvas().style.cursor = "";
  setHover(null);
  hoverPopup.remove();
});
map.on("mouseenter", "near-stops", () => (map.getCanvas().style.cursor = "pointer"));
map.on("mouseleave", "near-stops", () => (map.getCanvas().style.cursor = ""));

window.addEventListener("hashchange", () => {
  const h = readHash();
  if (!h) return;
  Object.assign(state, h);
  radiusInput.value = String(state.radius);
  centerMarker.setLngLat([state.lon, state.lat]);
  fitNext = true;
  renderModes();
  renderProfiles();
  renderFilters();
  renderDepth();
  update();
  void updateIsochrones();
});

// ---------------------------------------------------------------- pesquisa

searchForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = searchInput.value.trim();
  if (q.length < 3) return;
  showResults(null, "A pesquisar…");
  try {
    const places = await searchPlaces(q);
    if (places.length === 1) choosePlace(places[0]);
    else showResults(places, places.length ? "" : "Nada encontrado na zona de Lisboa.");
  } catch (err) {
    if ((err as Error).name !== "AbortError") showResults(null, "A pesquisa falhou. Tenta de novo.");
  }
});

searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideResults();
  if (e.key === "ArrowDown") (searchResults.querySelector("button") as HTMLButtonElement | null)?.focus();
});
searchResults.addEventListener("keydown", (e) => {
  const items = [...searchResults.querySelectorAll("button")];
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "ArrowDown") items[Math.min(i + 1, items.length - 1)]?.focus();
  if (e.key === "ArrowUp") (i <= 0 ? searchInput : items[i - 1]).focus();
  if (e.key === "Escape") hideResults();
});

function showResults(places: Place[] | null, message: string) {
  searchResults.hidden = false;
  if (!places || !places.length) {
    searchResults.innerHTML = `<li class="msg">${esc(message)}</li>`;
    return;
  }
  searchResults.replaceChildren(
    ...places.map((p) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.innerHTML = `<span class="label">${esc(p.label)}</span><span class="detail">${esc(p.detail)}</span>`;
      b.addEventListener("click", () => choosePlace(p));
      li.append(b);
      return li;
    }),
  );
}

function hideResults() {
  searchResults.hidden = true;
  searchResults.replaceChildren();
}

function choosePlace(p: Place) {
  hideResults();
  searchInput.value = p.label;
  setCenter(p.lat, p.lon);
}

// ---------------------------------------------------------------- estado

function setCenter(lat: number, lon: number) {
  state.lat = lat;
  state.lon = lon;
  state.focus = null;
  fitNext = true;
  centerMarker.setLngLat([lon, lat]);
  stopPopup.remove();
  update();
  void updateIsochrones();
}

function setFocus(key: string | null) {
  state.focus = state.focus === key ? null : key;
  applyLineStyles();
  renderList();
  if (state.focus) fitLine(state.focus);
}

function setHover(key: string | null) {
  if (state.hover === key) return;
  state.hover = key;
  applyLineStyles();
  const chain = new Set(key ? viaChain(key) : []);
  for (const li of linesEl.querySelectorAll<HTMLElement>("li[data-key]")) {
    li.classList.toggle("hover", chain.has(li.dataset.key!));
  }
}

function toggleMode(mode: number) {
  if (state.modes.has(mode)) state.modes.delete(mode);
  else state.modes.add(mode);
  renderModes();
  update();
}

/** #lat,lon,raio[,modos] — modos só quando não são todos, ex. "13" = metro + autocarro */
/**
 * Estado no URL: #lat,lon,raio&chave=valor…
 *   m=13          modos (só quando não são todos; ex.: metro + autocarro)
 *   a=bike        alcance (walk | bike | ebike | car)
 *   s=in          sentido dos filtros de tempo (por omissão "out", sair)
 *   dia=s         tipo de dia (u | s | d)
 *   h=480-540     janela horária em minutos (08:00–09:00)
 *   dur=20-50     duração da viagem em minutos
 *   n=2           níveis de profundidade (1–3)
 *   w=300         metros a pé num transbordo
 *   r=23          níveis só com metro/comboio
 *   v=p           vista das paragens alcançadas (por omissão, linhas)
 * Também lê o formato antigo #lat,lon,raio[,modos][,alcance].
 */
function readHash(): Partial<State> | null {
  const m = location.hash.match(/^#(-?[\d.]+),(-?[\d.]+)(?:,(\d+))?(.*)$/);
  if (!m) return null;
  const h: Partial<State> = { lat: Number(m[1]), lon: Number(m[2]), radius: m[3] ? Number(m[3]) : DEFAULT.r };
  const rest = m[4];
  let modes = "";
  let reach = "";
  const old = rest.match(/^,(\d*)(?:,([a-z]+))?$/);
  if (old) [modes, reach] = [old[1], old[2] ?? ""];
  const q = new URLSearchParams(rest.startsWith("&") ? rest.slice(1) : "");
  modes = q.get("m") ?? modes;
  reach = q.get("a") ?? reach;
  h.modes = modes ? new Set([...modes].map(Number)) : new Set(Object.keys(MODES).map(Number));
  h.reach = reach in PROFILES && isochronesAvailable ? (reach as Profile) : null;
  h.dir = q.get("s") === "in" ? "in" : "out";
  const day = q.get("dia");
  h.day = day && day in DAYS ? (day as Day) : todayType();
  h.window = pair(q.get("h"));
  h.duration = pair(q.get("dur"));
  h.levels = Math.min(MAX_LEVELS, Math.max(1, Number(q.get("n")) || 1));
  h.walk = Math.min(800, Math.max(100, Number(q.get("w")) || 300));
  h.railOnly = new Set([...(q.get("r") ?? "")].map(Number).filter((n) => n >= 2 && n <= MAX_LEVELS));
  h.view = q.get("v") === "p" ? "stops" : q.get("v") === "a" ? "area" : "lines";
  h.homeWalk = Math.min(1000, Math.max(200, Number(q.get("c")) || 500));
  return h;
}

function pair(v: string | null): [number, number] | null {
  const m = v?.match(/^(\d+)-(\d+)$/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function writeHash() {
  const available = network?.modes() ?? [];
  const q = new URLSearchParams();
  if (!available.every((m) => state.modes.has(m)))
    q.set("m", [...state.modes].filter((m) => available.includes(m)).sort().join(""));
  if (state.reach) q.set("a", state.reach);
  if (filterActive(timeFilter())) {
    if (state.dir === "in") q.set("s", "in");
    if (state.day !== todayType()) q.set("dia", state.day);
    if (state.window) q.set("h", state.window.join("-"));
    if (state.duration) q.set("dur", state.duration.join("-"));
  }
  if (state.levels > 1) {
    q.set("n", String(state.levels));
    if (state.walk !== 300) q.set("w", String(state.walk));
    const r = [...state.railOnly].filter((l) => l <= state.levels).sort().join("");
    if (r) q.set("r", r);
  }
  if (state.view === "stops" && state.levels > 1) q.set("v", "p");
  if (state.view === "area") {
    q.set("v", "a");
    if (state.homeWalk !== 500) q.set("c", String(state.homeWalk));
  }
  const params = q.toString();
  const h = `#${state.lat.toFixed(5)},${state.lon.toFixed(5)},${state.radius}${params ? `&${params}` : ""}`;
  if (location.hash !== h) history.replaceState(null, "", h);
}

/** tipo de dia de hoje (sem feriados) */
function todayType(): Day {
  const wd = new Date().getDay();
  return wd === 0 ? "d" : wd === 6 ? "s" : "u";
}

// ---------------------------------------------------------------- render

async function update() {
  radiusValue.textContent = formatDistance(state.radius);
  (map.getSource("radius") as GeoJSONSource | undefined)?.setData({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [circle(state.lat, state.lon, state.radius)] },
  });
  if (!network) return;
  writeHash();

  const nearby = network.stopsWithin(state.lat, state.lon, state.radius, state.modes);
  nearbyLines = network.linesAt(nearby, state.modes);
  if (state.focus && state.levels === 1 && !nearbyLines.some((n) => n.key === state.focus)) state.focus = null;

  const token = ++renderToken;
  const tf = timeFilter();
  const filtering = filterActive(tf);
  if (filtering) {
    summaryEl.textContent = "A filtrar horários…";
    nearbyLines = await applyTimeFilter(nearbyLines, nearby, tf);
    if (token !== renderToken) return;
  }

  depthLines = [];
  depthStops = [];
  viaFrom.clear();
  if ((state.levels > 1 || state.view === "area") && nearbyLines.length) {
    summaryEl.textContent = state.levels > 1 ? "A calcular transbordos…" : "A calcular a área…";
    const common = {
      levels: state.levels,
      walk: state.walk,
      railOnly: [false, false, state.railOnly.has(2), state.railOnly.has(3)],
      modes: state.modes,
      dir: state.dir,
    };
    // com filtros de tempo: encaminhamento com horários (RAPTOR); sem
    // janela, usa-se 8:00–9:00 como referência
    const res = filtering
      ? await exploreTimed(network.feeds, nearbyLines, nearby, {
          ...common,
          day: state.day,
          window: state.window ?? [480, 540],
          duration: state.duration,
        })
      : await explore(network.feeds, nearbyLines, nearby, common);
    if (token !== renderToken) return;
    depthLines = res.lines.filter((l) => l.level > 1);
    depthStops = res.stops;
    for (const l of depthLines) if (l.via) viaFrom.set(l.key, l.via.from);
  }
  lastArea =
    state.view === "area" && depthStops.length
      ? buildArea(depthStops, {
          walk: state.homeWalk,
          maxDur: filtering ? (state.duration?.[1] ?? 120) : null,
        })
      : null;
  const perLevel = [2, 3]
    .map((lvl) => [lvl, depthLines.filter((l) => l.level === lvl).length] as const)
    .filter(([lvl]) => lvl <= state.levels)
    .map(([lvl, n]) => ` · <strong>+${n}</strong> com ${lvl - 1} transbordo${lvl > 2 ? "s" : ""}`)
    .join("");

  summaryEl.innerHTML = nearby.length
    ? `<strong>${nearby.length}</strong> paragens · <strong>${nearbyLines.length}</strong> linhas${
        state.levels > 1 ? " diretas" : ""
      }${perLevel}${filtering ? ` <small>· ${esc(filterSummary(tf))}</small>` : ""}${
        filtering && state.levels > 1 && !state.window
          ? "<br><small>Transbordos calculados com saída entre 8:00 e 9:00 (sem janela horária definida).</small>"
          : ""
      }${state.view === "area" ? areaSummary(filtering) : ""}${
        state.levels > 1 && state.view === "stops" && filtering
          ? `<br><small>Cor = minutos ${state.dir === "out" ? "até lá" : "desde lá"}: ${durLegend()}</small>`
          : ""
      }`
    : state.modes.size === 0
      ? "Escolhe pelo menos um modo de transporte."
      : "Nenhuma paragem neste raio.<br><small>Aumenta o raio ou escolhe outro ponto.</small>";
  if (filtering && nearby.length && !nearbyLines.length) {
    summaryEl.innerHTML += "<br><small>Nenhuma linha cumpre os filtros de tempo.</small>";
  }
  renderList();
  if (!mapReady) return;

  (map.getSource("near-stops") as GeoJSONSource).setData({
    type: "FeatureCollection",
    features: nearby.map(({ feed, stop }) => point(stop[3], stop[2], { feed: feed.id, id: stop[0] })),
  });
  (map.getSource("area") as GeoJSONSource).setData(lastArea?.geojson ?? { type: "FeatureCollection", features: [] });
  (map.getSource("reached") as GeoJSONSource).setData({
    type: "FeatureCollection",
    features:
      state.view === "stops"
        ? depthStops.map(({ feed, stop, level, dur }) => {
            const s = feed.index.stops[stop];
            return point(s[3], s[2], { lvl: level, color: dur === undefined ? LEVEL_COLORS[level] : durColor(dur) });
          })
        : [],
  });

  // traçados: carregados por linha, só quando precisos. Com filtro de
  // duração desenha-se só o troço alcançável (e, mais fino, o caminho até lá).
  const features: GeoJSON.Feature[] = [];
  await Promise.all(
    nearbyLines.flatMap(({ key, feed, line, patterns, results }) =>
      patterns.map(async ([patternId]) => {
        const coords = await feed.shape(line, patternId);
        if (!coords) return;
        const props = { key, color: line.color, w: lineWeight(line), o: 1, lvl: 1 };
        const r = results?.get(patternId);
        if (r?.reach) {
          if (r.ride && r.ride[0] !== r.ride[1])
            features.push(lineFeature(slice(coords, r.ride), { ...props, w: props.w * 0.5, o: 0.5 }));
          features.push(lineFeature(slice(coords, r.reach), props));
        } else {
          features.push(lineFeature(coords, props));
        }
      }),
    ),
  );
  // níveis 2+: só o troço percorrido, mais fino e mais esbatido a cada nível
  if (state.view !== "stops")
    await Promise.all(
      depthLines.flatMap((dl) =>
        [...dl.spans].map(async ([pi, span]) => {
          const [coords, net] = await Promise.all([
            dl.feed.shape(dl.line, dl.feed.index.patterns[pi][0]),
            loadNetwork(dl.feed),
          ]);
          if (!coords) return;
          const f = dl.level === 2 ? [0.7, 0.7] : [0.5, 0.5];
          const props = { key: dl.key, color: dl.line.color, w: lineWeight(dl.line) * f[0], o: f[1], lvl: dl.level };
          const reach = dl.reach?.get(pi);
          if (dl.reach) {
            // com duração: troço percorrido fino, parte dentro do intervalo normal
            features.push(lineFeature(slice(coords, spanVertices(net[pi], span)), { ...props, w: props.w * 0.5, o: props.o * 0.6 }));
            if (reach) features.push(lineFeature(slice(coords, spanVertices(net[pi], reach)), props));
          } else {
            features.push(lineFeature(slice(coords, spanVertices(net[pi], span)), props));
          }
        }),
      ),
    );
  if (token !== renderToken) return; // chegou um update mais recente entretanto
  // níveis mais baixos e linhas do topo da lista ficam por cima no mapa
  const rank = new Map([...nearbyLines.map((n) => n.key), ...depthLines.map((d) => d.key)].map((k, i) => [k, i]));
  features.sort(
    (a, b) =>
      b.properties!.lvl - a.properties!.lvl || rank.get(b.properties!.key)! - rank.get(a.properties!.key)!,
  );
  (map.getSource("routes") as GeoJSONSource).setData({ type: "FeatureCollection", features });
  applyLineStyles();
  if (fitNext && features.length) {
    fitNext = false;
    fitFeatures(features);
  }
}

/** Aplica horário/duração às linhas do raio; as que não passam saem. */
async function applyTimeFilter(lines: NearbyLine[], nearby: NearbyStop[], tf: TimeFilter): Promise<NearbyLine[]> {
  const near = new Map<string, Map<string, number>>();
  for (const { feed, stop, distance } of nearby) {
    if (!near.has(feed.id)) near.set(feed.id, new Map());
    near.get(feed.id)!.set(stop[0], distance);
  }
  const out = await Promise.all(
    lines.map(async (n) => {
      const times = await n.feed.times(n.line);
      const results = new Map<string, PatternResult>();
      for (const [pid] of n.patterns) {
        const r = evaluate(times[pid], near.get(n.feed.id)!, tf);
        if (r) results.set(pid, r);
      }
      if (!results.size) return null;
      // frequência de um sentido: soma das variantes de cada sentido, o maior
      const byDir = new Map<number, number>();
      for (const [pid, , , dir] of n.patterns)
        if (results.has(pid)) byDir.set(dir, (byDir.get(dir) ?? 0) + results.get(pid)!.trips);
      const trips = Math.max(...byDir.values());
      return {
        ...n,
        patterns: n.patterns.filter((p) => results.has(p[0])),
        results,
        info: describe(trips, tf),
      } satisfies NearbyLine;
    }),
  );
  return out.filter((n): n is NonNullable<typeof n> => n !== null);
}

function slice(coords: LngLat[], [a, b]: [number, number]): LngLat[] {
  const part = coords.slice(Math.min(a, b), Math.max(a, b) + 1);
  return part.length > 1 ? part : coords.slice(Math.max(0, a - 1), a + 1);
}

function timeFilter(): TimeFilter {
  return { dir: state.dir, day: state.day, window: state.window, duration: state.duration };
}

function filterSummary(tf: TimeFilter): string {
  const parts = [DAYS[tf.day]];
  if (tf.window) parts.push(`${tf.dir === "out" ? "a sair" : "a chegar"} ${formatClock(tf.window[0])}–${formatClock(tf.window[1])}`);
  if (tf.duration) parts.push(`${tf.duration[0]}–${tf.duration[1]} min de viagem`);
  return parts.join(", ");
}

function renderFilters() {
  const tf = timeFilter();
  for (const b of filtersEl.querySelectorAll<HTMLButtonElement>("[data-dir]"))
    b.setAttribute("aria-pressed", String(b.dataset.dir === tf.dir));
  for (const b of filtersEl.querySelectorAll<HTMLButtonElement>("[data-day]"))
    b.setAttribute("aria-pressed", String(b.dataset.day === tf.day));
  winOn.checked = !!tf.window;
  durOn.checked = !!tf.duration;
  if (tf.window) {
    winFrom.value = clockInput(tf.window[0]);
    winTo.value = clockInput(tf.window[1]);
  }
  if (tf.duration) {
    durMin.value = String(tf.duration[0]);
    durMax.value = String(tf.duration[1]);
  }
  winFrom.disabled = winTo.disabled = !tf.window;
  durMin.disabled = durMax.disabled = !tf.duration;
  const active = filterActive(tf);
  filtersEl.classList.toggle("active", active);
  if (active) filtersEl.open = true;
  $("#filters-badge").textContent = active ? "ativos" : "";
}

function readFilterInputs() {
  const a = parseClock(winFrom.value);
  const b = parseClock(winTo.value);
  state.window = winOn.checked && a !== null && b !== null ? [a, b] : null;
  let lo = Math.max(0, Number(durMin.value) || 0);
  let hi = Math.max(0, Number(durMax.value) || 0);
  if (lo > hi) [lo, hi] = [hi, lo];
  state.duration = durOn.checked && hi > 0 ? [lo, hi] : null;
  renderFilters();
  renderDepth();
  update();
}

function clockInput(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

const DUR_STOPS: [number, string][] = [
  [0, "#16A34A"],
  [20, "#EAB308"],
  [40, "#F97316"],
  [60, "#DC2626"],
  [90, "#7C3AED"],
];

/** cor por duração (verde → roxo), interpolada entre DUR_STOPS */
function durColor(d: number): string {
  for (let i = 1; i < DUR_STOPS.length; i++) {
    const [b, cb] = DUR_STOPS[i];
    if (d <= b) {
      const [a, ca] = DUR_STOPS[i - 1];
      const t = (d - a) / (b - a);
      const mix = (k: number) =>
        Math.round(parseInt(ca.slice(k, k + 2), 16) * (1 - t) + parseInt(cb.slice(k, k + 2), 16) * t)
          .toString(16)
          .padStart(2, "0");
      return `#${mix(1)}${mix(3)}${mix(5)}`;
    }
  }
  return DUR_STOPS[DUR_STOPS.length - 1][1];
}

function durLegend(): string {
  return DUR_STOPS.map(([m, c]) => `<span class="swatch" style="background:${c}"></span>${m}`).join(" ") + "+ min";
}

function areaSummary(filtering: boolean): string {
  if (!lastArea) return "<br><small>Área: nenhuma paragem alcançada.</small>";
  const km2 = lastArea.km2.toLocaleString("pt-PT", { maximumFractionDigits: 1 });
  const swatches = Array.from(
    { length: CLASSES },
    (_, c) => `<span class="swatch" style="background:${AREA_COLOR};opacity:${areaOpacity(c)}"></span>`,
  ).join("");
  return `<br><small>Área a ≤ ${state.homeWalk} m de uma paragem: <strong>${km2} km²</strong>${
    lastArea.best !== null ? ` · melhor ${Math.round(lastArea.best)} min porta a porta` : ""
  }<br>${filtering ? "menos tempo + mais linhas" : "mais linhas"} = mais escuro: ${swatches}</small>`;
}

function areaOpacity(c: number): number {
  return 0.12 + (0.6 * c) / (CLASSES - 1);
}

function exportArea() {
  if (!lastArea) return;
  const data = {
    ...lastArea.geojson,
    daqui: {
      url: location.href,
      ponto: [state.lon, state.lat],
      sentido: state.dir === "in" ? "chegar" : "sair",
      dia: state.day,
      janela: state.window,
      duracao: state.duration,
      niveis: state.levels,
      casaParagemMetros: state.homeWalk,
      classes: CLASSES,
      geradoEm: new Date().toISOString(),
    },
  };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/geo+json" }));
  a.download = `daqui-area-${state.lat.toFixed(3)},${state.lon.toFixed(3)}.geojson`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** a linha e as linhas dos níveis anteriores que levam até ela */
function viaChain(key: string): string[] {
  const out = [key];
  let k: string | undefined = key;
  while ((k = viaFrom.get(k)) && !out.includes(k)) out.push(k);
  return out;
}

function renderDepth() {
  for (const b of depthEl.querySelectorAll<HTMLButtonElement>("[data-levels]"))
    b.setAttribute("aria-pressed", String(Number(b.dataset.levels) === state.levels));
  for (const b of depthEl.querySelectorAll<HTMLButtonElement>("[data-view]"))
    b.setAttribute("aria-pressed", String(b.dataset.view === state.view));
  for (const c of depthEl.querySelectorAll<HTMLInputElement>("[data-rail]")) {
    const lvl = Number(c.dataset.rail);
    c.checked = state.railOnly.has(lvl);
    c.disabled = lvl > state.levels;
    c.closest("label")!.classList.toggle("off", lvl > state.levels);
  }
  walkInput.value = String(state.walk);
  walkValue.textContent = `${state.walk} m`;
  homeInput.value = String(state.homeWalk);
  homeValue.textContent = `${state.homeWalk} m`;
  $("#area-controls").hidden = state.view !== "area";
  const active = state.levels > 1 || state.view === "area";
  $("#depth-note").textContent = filterActive(timeFilter())
    ? `Com horários: transbordo que chega mais cedo, a pé a ${String(WALK_M_PER_MIN * 0.06).replace(".", ",")} km/h e ${MIN_TRANSFER} min mínimo para mudar.`
    : "Sem horários: mostra que linhas se ligam a quê. Ativa um filtro de horário ou duração para contar esperas e tempos.";
  depthEl.classList.toggle("active", active);
  if (active) depthEl.open = true;
  $("#depth-badge").textContent = active
    ? [state.levels > 1 ? `${state.levels} níveis` : "", state.view === "area" ? "área" : ""].filter(Boolean).join(" · ")
    : "";
}

function renderModes() {
  if (!network) return;
  modesEl.replaceChildren(
    ...network.modes().map((m) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = MODES[m];
      b.className = "chip";
      b.setAttribute("aria-pressed", String(state.modes.has(m)));
      b.addEventListener("click", () => toggleMode(m));
      return b;
    }),
  );
}

function renderProfiles() {
  if (!isochronesAvailable) return;
  reachEl.hidden = false;
  profilesEl.replaceChildren(
    ...(Object.keys(PROFILES) as Profile[]).map((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = PROFILES[p].label;
      b.className = "chip";
      b.style.setProperty("--chip", PROFILES[p].color);
      b.setAttribute("aria-pressed", String(state.reach === p));
      b.addEventListener("click", () => {
        state.reach = state.reach === p ? null : p;
        renderProfiles();
        writeHash();
        void updateIsochrones(true);
      });
      return b;
    }),
  );
}

async function updateIsochrones(fit = false) {
  const src = map.getSource("iso") as GeoJSONSource | undefined;
  if (!src) return;
  const token = ++isoToken;
  const profile = state.reach;
  if (!profile) {
    src.setData({ type: "FeatureCollection", features: [] });
    reachStatus.textContent = "";
    return;
  }
  reachStatus.textContent = "A calcular…";
  try {
    const data = await isochrones(profile, state.lat, state.lon);
    if (token !== isoToken) return;
    const color = PROFILES[profile].color;
    map.setPaintProperty("iso-fill", "fill-color", color);
    map.setPaintProperty("iso-line", "line-color", color);
    src.setData(data);
    reachStatus.innerHTML = MINUTES.slice()
      .reverse()
      .map((m, i) => `<span class="swatch" style="background:${color};opacity:${0.3 * (MINUTES.length - i)}"></span>${m} min`)
      .join(" ");
    if (fit) {
      const bounds = new maplibregl.LngLatBounds();
      for (const f of data.features)
        for (const c of (f.geometry as GeoJSON.Polygon).coordinates[0]) bounds.extend(c as LngLat);
      if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 40 });
    }
  } catch (e) {
    if (token !== isoToken) return;
    reachStatus.textContent =
      e instanceof QuotaError
        ? "Limite diário de pedidos atingido. Tenta amanhã."
        : "Não foi possível calcular o alcance.";
    console.error(e);
  }
}

function renderList() {
  const items: HTMLElement[] = [];
  const header = (level: number, n: number) => {
    const h = document.createElement("li");
    h.className = "level-header";
    const label = level === 1 ? "Diretas" : `${level - 1} transbordo${level > 2 ? "s" : ""}`;
    h.innerHTML = `<span class="dot" style="background:${LEVEL_COLORS[level]}"></span>Nível ${level} · ${label} · ${n}`;
    return h;
  };
  if (state.levels > 1) items.push(header(1, nearbyLines.length));
  for (const { key, feed, line, patterns, nearest, info } of nearbyLines) {
    const heads = [...new Set(patterns.map((p) => p[2]).filter(Boolean))];
    items.push(
      lineItem(
        key,
        line,
        line.name === line.id ? feed.index.name : line.name,
        `${esc(feed.index.name)} · a ${formatDistance(nearest)}${
          heads.length ? ` · ${heads.map((h) => `→ ${esc(h)}`).join(" · ")}` : ""
        }`,
        info,
      ),
    );
  }
  for (let level = 2; level <= state.levels; level++) {
    const group = depthLines.filter((l) => l.level === level);
    if (!group.length) continue;
    items.push(header(level, group.length));
    for (const dl of group) {
      const from = dl.via && [...nearbyLines, ...depthLines].find((x) => x.key === dl.via!.from);
      const viaText = dl.via
        ? `${state.dir === "in" ? "depois" : "via"} ${from ? esc(from.line.id) : "?"} ${state.dir === "in" ? "em" : "→"} ${esc(dl.via.stop)}${dl.via.walk > 20 ? ` · ${dl.via.walk} m a pé` : ""}`
        : "";
      const when =
        dl.boardAt === undefined
          ? undefined
          : state.dir === "out"
            ? `apanha-se ~${Math.round(dl.boardAt)} min depois de sair`
            : `sai-se dela ~${Math.round(dl.boardAt)} min antes de chegar`;
      items.push(
        lineItem(
          dl.key,
          dl.line,
          dl.line.name === dl.line.id ? dl.feed.index.name : dl.line.name,
          `${esc(dl.feed.index.name)} · ${viaText}`,
          when,
        ),
      );
    }
  }
  linesEl.replaceChildren(...items);
}

function lineItem(key: string, line: Line, name: string, metaHtml: string, info?: string): HTMLElement {
  const li = document.createElement("li");
  li.dataset.key = key;
  li.classList.toggle("focus", state.focus === key);
  li.classList.toggle("dim", !!state.focus && state.focus !== key);
  li.innerHTML = `
    ${badge(line)}
    <div class="info">
      <div class="name">${esc(name)}</div>
      <div class="meta">${metaHtml}</div>${info ? `<div class="meta when">${esc(info)}</div>` : ""}
    </div>`;
  li.addEventListener("click", () => setFocus(key));
  li.addEventListener("mouseenter", () => setHover(key));
  li.addEventListener("mouseleave", () => setHover(null));
  return li;
}

function renderAttribution() {
  if (!network) return;
  $("#sources").innerHTML = network.feeds
    .map((f) => {
      const v = f.index.feedVersion ? ` <span class="v">${esc(f.index.feedVersion.slice(0, 8))}</span>` : "";
      const name = esc(f.index.attribution);
      return f.index.website
        ? `<a href="${esc(f.index.website)}" target="_blank" rel="noopener">${name}</a>${v}`
        : `${name}${v}`;
    })
    .join(" · ");
  if (network.failed.length) {
    $("#sources").insertAdjacentHTML("beforeend", `<br>Falhou: ${esc(network.failed.join(", "))}`);
  }
}

function applyLineStyles() {
  if (!map.getLayer("routes")) return;
  const { focus, hover } = state;
  map.setPaintProperty(
    "routes",
    "line-opacity",
    [
      "*",
      ["get", "o"],
      focus
        ? ["case", ["==", ["get", "key"], focus], 1, 0.12]
        : hover
          ? ["case", ["==", ["get", "key"], hover], 1, 0.35]
          : 0.85,
    ],
  );
  map.setPaintProperty("routes-casing", "line-opacity", focus || hover ? 0.3 : 0.9);
  const hl = hover ?? focus;
  map.setFilter("routes-hl", ["in", ["get", "key"], ["literal", hl ? viaChain(hl) : []]]);
}

function fitLine(key: string) {
  const src = map.getSource("routes") as GeoJSONSource;
  void src.getData().then((data) =>
    fitFeatures((data as GeoJSON.FeatureCollection).features.filter((f) => f.properties?.key === key)),
  );
}

function fitFeatures(features: GeoJSON.Feature[]) {
  const bounds = new maplibregl.LngLatBounds();
  for (const f of features) {
    for (const c of (f.geometry as GeoJSON.LineString).coordinates) bounds.extend(c as LngLat);
  }
  if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 60, maxZoom: 15 });
}

function showStopPopup(feedId: string, stopId: string) {
  const feed = network?.feed(feedId) as Feed;
  const stop = feed.index.stops.find((s) => s[0] === stopId)!;
  const lines = feed
    .linesOfStop(stop)
    .filter((l) => state.modes.has(l.type))
    .sort((a, b) => a.id.localeCompare(b.id, "pt", { numeric: true }));
  stopPopup
    .setLngLat([stop[3], stop[2]])
    .setHTML(
      `<div class="stop-popup"><strong>${esc(stop[1])}</strong><small>${esc(feed.index.name)} · #${esc(stop[0])}</small>
       <div class="badges">${lines.map(badge).join("")}</div></div>`,
    )
    .addTo(map);
}

function addLayers() {
  const empty: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
  for (const id of ["iso", "radius", "area", "all-stops", "reached", "near-stops", "routes"]) {
    map.addSource(id, { type: "geojson", data: empty });
  }

  // largura das linhas: base × peso do modo (metro/comboio mais grossos)
  const width = (lo: number, hi: number): maplibregl.ExpressionSpecification => [
    "interpolate",
    ["linear"],
    ["zoom"],
    10,
    ["*", lo, ["get", "w"]],
    15,
    ["*", hi, ["get", "w"]],
  ];

  // isócronas por baixo de tudo: as 3 áreas sobrepõem-se e o centro fica mais escuro
  map.addLayer({
    id: "iso-fill",
    type: "fill",
    source: "iso",
    paint: { "fill-color": "#000", "fill-opacity": 0.1 },
  });
  map.addLayer({
    id: "iso-line",
    type: "line",
    source: "iso",
    paint: { "line-color": "#000", "line-width": 1, "line-opacity": 0.5 },
  });
  map.addLayer({
    id: "radius-fill",
    type: "fill",
    source: "radius",
    paint: { "fill-color": "#111", "fill-opacity": 0.05 },
  });
  map.addLayer({
    id: "radius-line",
    type: "line",
    source: "radius",
    paint: { "line-color": "#111", "line-width": 1.5, "line-dasharray": [2, 2] },
  });
  map.addLayer({
    id: "all-stops",
    type: "circle",
    source: "all-stops",
    minzoom: 14,
    paint: { "circle-radius": 2.5, "circle-color": "#999", "circle-opacity": 0.6 },
  });
  map.addLayer({
    id: "area",
    type: "fill",
    source: "area",
    paint: {
      "fill-color": AREA_COLOR,
      "fill-opacity": ["interpolate", ["linear"], ["get", "c"], 0, areaOpacity(0), CLASSES - 1, areaOpacity(CLASSES - 1)],
      "fill-antialias": false,
    },
  });
  map.addLayer({
    id: "routes-casing",
    type: "line",
    source: "routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#fff", "line-width": width(3, 7) },
  });
  map.addLayer({
    id: "routes",
    type: "line",
    source: "routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": width(1.5, 4) },
  });
  map.addLayer({
    id: "routes-hl",
    type: "line",
    source: "routes",
    filter: ["==", ["get", "key"], ""],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": width(4, 8) },
  });
  map.addLayer({
    id: "reached",
    type: "circle",
    source: "reached",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, ["match", ["get", "lvl"], 1, 3, 2], 15, 6],
      "circle-color": ["get", "color"],
      "circle-opacity": 0.8,
      "circle-stroke-color": "#fff",
      "circle-stroke-width": 0.5,
    },
  });
  map.addLayer({
    id: "near-stops",
    type: "circle",
    source: "near-stops",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 3, 16, 6],
      "circle-color": "#fff",
      "circle-stroke-color": "#111",
      "circle-stroke-width": 2,
    },
  });

  // desenha o círculo do raio já, antes de os dados chegarem
  void update();
}

// ---------------------------------------------------------------- utilitários

function lineWeight(line: Line): number {
  return line.type === 1 || line.type === 2 ? 1.8 : 1;
}

function point(lon: number, lat: number, properties: Record<string, unknown>): GeoJSON.Feature {
  return { type: "Feature", properties, geometry: { type: "Point", coordinates: [lon, lat] } };
}

function lineFeature(coordinates: LngLat[], properties: Record<string, unknown>): GeoJSON.Feature {
  return { type: "Feature", properties, geometry: { type: "LineString", coordinates } };
}

function badge(line: Line): string {
  return `<span class="badge" style="background:${line.color};color:${line.textColor}">${esc(line.id)}</span>`;
}

function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0).replace(".", ",")} km`;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
