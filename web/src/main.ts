import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// O MapLibre 6 procura o worker ao lado do seu próprio .mjs, o que deixa de
// existir depois do bundling; damos-lhe o URL explicitamente.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "./style.css";

import { MODES, Network, type Feed, type Line, type NearbyLine } from "./data";
import { circle, type LngLat } from "./geo";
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
const profilesEl = $("#profiles");
const reachStatus = $("#reach-status");

const state: State = {
  lat: DEFAULT.lat,
  lon: DEFAULT.lon,
  radius: DEFAULT.r,
  modes: new Set(Object.keys(MODES).map(Number)),
  reach: null,
  focus: null,
  hover: null,
  ...readHash(),
};
let network: Network | undefined;
let nearbyLines: NearbyLine[] = [];
let renderToken = 0;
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
  for (const li of linesEl.children) {
    li.classList.toggle("hover", (li as HTMLElement).dataset.key === key);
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
 * #lat,lon,raio[,modos][,alcance]
 *   modos: só quando não são todos, ex. "13" = metro + autocarro
 *   alcance: walk | bike | ebike | car
 * ex.: #38.74180,-9.16660,500  ·  #38.74180,-9.16660,500,0  ·  #38.74180,-9.16660,500,,bike
 */
function readHash(): Partial<State> | null {
  const m = location.hash.match(/^#(-?[\d.]+),(-?[\d.]+)(?:,(\d+))?(?:,(\d*))?(?:,([a-z]+))?/);
  if (!m) return null;
  const h: Partial<State> = { lat: Number(m[1]), lon: Number(m[2]), radius: m[3] ? Number(m[3]) : DEFAULT.r };
  h.modes = m[4] ? new Set([...m[4]].map(Number)) : new Set(Object.keys(MODES).map(Number));
  h.reach = m[5] && m[5] in PROFILES && isochronesAvailable ? (m[5] as Profile) : null;
  return h;
}

function writeHash() {
  const available = network?.modes() ?? [];
  const all = available.every((m) => state.modes.has(m));
  let modes = all ? "" : `,${[...state.modes].filter((m) => available.includes(m)).sort().join("")}`;
  if (state.reach) modes = `${modes || ","},${state.reach}`;
  const h = `#${state.lat.toFixed(5)},${state.lon.toFixed(5)},${state.radius}${modes}`;
  if (location.hash !== h) history.replaceState(null, "", h);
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
  if (state.focus && !nearbyLines.some((n) => n.key === state.focus)) state.focus = null;

  summaryEl.innerHTML = nearby.length
    ? `<strong>${nearby.length}</strong> paragens · <strong>${nearbyLines.length}</strong> linhas`
    : state.modes.size === 0
      ? "Escolhe pelo menos um modo de transporte."
      : "Nenhuma paragem neste raio.<br><small>Aumenta o raio ou escolhe outro ponto.</small>";
  renderList();
  if (!mapReady) return;

  (map.getSource("near-stops") as GeoJSONSource).setData({
    type: "FeatureCollection",
    features: nearby.map(({ feed, stop }) => point(stop[3], stop[2], { feed: feed.id, id: stop[0] })),
  });

  // traçados: carregados por linha, só quando precisos
  const token = ++renderToken;
  const features: GeoJSON.Feature[] = [];
  await Promise.all(
    nearbyLines.flatMap(({ key, feed, line, patterns }) =>
      patterns.map(async ([patternId]) => {
        const coords = await feed.shape(line, patternId);
        if (coords) features.push(lineFeature(coords, { key, color: line.color, w: lineWeight(line) }));
      }),
    ),
  );
  if (token !== renderToken) return; // chegou um update mais recente entretanto
  // as linhas do topo da lista ficam por cima no mapa
  const rank = new Map(nearbyLines.map((n, i) => [n.key, i]));
  features.sort((a, b) => rank.get(b.properties!.key)! - rank.get(a.properties!.key)!);
  (map.getSource("routes") as GeoJSONSource).setData({ type: "FeatureCollection", features });
  applyLineStyles();
  if (fitNext && features.length) {
    fitNext = false;
    fitFeatures(features);
  }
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
  linesEl.replaceChildren(
    ...nearbyLines.map(({ key, feed, line, patterns, nearest }) => {
      const li = document.createElement("li");
      li.dataset.key = key;
      li.classList.toggle("focus", state.focus === key);
      li.classList.toggle("dim", !!state.focus && state.focus !== key);
      const heads = [...new Set(patterns.map((p) => p[2]).filter(Boolean))];
      const name = line.name === line.id ? feed.index.name : line.name;
      li.innerHTML = `
        ${badge(line)}
        <div class="info">
          <div class="name">${esc(name)}</div>
          <div class="meta">${esc(feed.index.name)} · a ${formatDistance(nearest)}${
            heads.length ? ` · ${heads.map((h) => `→ ${esc(h)}`).join(" · ")}` : ""
          }</div>
        </div>`;
      li.addEventListener("click", () => setFocus(key));
      li.addEventListener("mouseenter", () => setHover(key));
      li.addEventListener("mouseleave", () => setHover(null));
      return li;
    }),
  );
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
    focus
      ? ["case", ["==", ["get", "key"], focus], 1, 0.12]
      : hover
        ? ["case", ["==", ["get", "key"], hover], 1, 0.35]
        : 0.85,
  );
  map.setPaintProperty("routes-casing", "line-opacity", focus || hover ? 0.3 : 0.9);
  map.setFilter("routes-hl", ["==", ["get", "key"], hover ?? focus ?? ""]);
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
  for (const id of ["iso", "radius", "all-stops", "near-stops", "routes"]) {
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
