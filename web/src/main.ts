import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// O MapLibre 6 procura o worker ao lado do seu próprio .mjs, o que deixa de
// existir depois do bundling; damos-lhe o URL explicitamente.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "./style.css";

import { Feed, type Line, type NearbyLine, type Stop } from "./data";
import { circle, type LngLat } from "./geo";

// Ponto de demonstração quando não há nada no URL: Sete Rios, onde muitas
// linhas da Carris Metropolitana terminam.
const DEFAULT = { lat: 38.7418, lon: -9.1666, r: 500 };

interface State {
  lat: number;
  lon: number;
  radius: number;
  focus: string | null;
  hover: string | null;
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const radiusInput = $<HTMLInputElement>("#radius");
const radiusValue = $<HTMLOutputElement>("#radius-value");
const summaryEl = $("#summary");
const linesEl = $<HTMLUListElement>("#lines");

const state: State = { ...DEFAULT, radius: DEFAULT.r, focus: null, hover: null, ...readHash() };
let feed: Feed;
let nearbyLines: NearbyLine[] = [];
let renderToken = 0;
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
const stopPopup = new maplibregl.Popup({ maxWidth: "280px" });

// ---------------------------------------------------------------- arranque

map.on("load", async () => {
  addLayers();
  try {
    feed = await Feed.load("cm");
  } catch (e) {
    summaryEl.textContent = `Erro a carregar os dados: ${(e as Error).message}`;
    return;
  }
  $("#feed-version").textContent = feed.index.feedVersion?.slice(0, 8) ?? "?";
  (map.getSource("all-stops") as GeoJSONSource).setData({
    type: "FeatureCollection",
    features: feed.index.stops.map((s) => point(s[3], s[2], { id: s[0] })),
  });
  update();
});

radiusInput.value = String(state.radius);
radiusInput.addEventListener("input", () => {
  state.radius = Number(radiusInput.value);
  update();
});

map.on("click", (e) => {
  const hit = map.queryRenderedFeatures(e.point, { layers: ["near-stops"] })[0];
  if (hit) {
    showStopPopup(hit.properties.id as string);
    return;
  }
  setCenter(e.lngLat.lat, e.lngLat.lng);
});

map.on("mousemove", "routes", (e) => {
  const lineId = e.features?.[0]?.properties.line as string | undefined;
  if (!lineId) return;
  map.getCanvas().style.cursor = "pointer";
  setHover(lineId);
  const line = nearbyLines.find((n) => n.line.id === lineId)?.line;
  if (line) hoverPopup.setLngLat(e.lngLat).setHTML(lineLabel(line)).addTo(map);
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
  update();
});

// ---------------------------------------------------------------- estado

function setCenter(lat: number, lon: number) {
  state.lat = lat;
  state.lon = lon;
  state.focus = null;
  fitNext = true;
  centerMarker.setLngLat([lon, lat]);
  stopPopup.remove();
  update();
}

function setFocus(lineId: string | null) {
  state.focus = state.focus === lineId ? null : lineId;
  applyLineStyles();
  renderList();
  if (state.focus) fitLine(state.focus);
}

function setHover(lineId: string | null) {
  if (state.hover === lineId) return;
  state.hover = lineId;
  applyLineStyles();
  for (const li of linesEl.children) {
    li.classList.toggle("hover", (li as HTMLElement).dataset.line === lineId);
  }
}

function readHash(): Partial<State> | null {
  const m = location.hash.match(/^#(-?[\d.]+),(-?[\d.]+)(?:,(\d+))?/);
  if (!m) return null;
  return { lat: Number(m[1]), lon: Number(m[2]), radius: m[3] ? Number(m[3]) : DEFAULT.r };
}

function writeHash() {
  const h = `#${state.lat.toFixed(5)},${state.lon.toFixed(5)},${state.radius}`;
  if (location.hash !== h) history.replaceState(null, "", h);
}

// ---------------------------------------------------------------- render

async function update() {
  radiusValue.textContent = formatDistance(state.radius);
  writeHash();
  (map.getSource("radius") as GeoJSONSource | undefined)?.setData({
    type: "Feature",
    properties: {},
    geometry: { type: "Polygon", coordinates: [circle(state.lat, state.lon, state.radius)] },
  });
  if (!feed) return;

  const nearby = feed.stopsWithin(state.lat, state.lon, state.radius);
  nearbyLines = feed.linesAt(nearby);
  if (state.focus && !nearbyLines.some((n) => n.line.id === state.focus)) state.focus = null;

  (map.getSource("near-stops") as GeoJSONSource).setData({
    type: "FeatureCollection",
    features: nearby.map(({ stop }) => point(stop[3], stop[2], { id: stop[0], name: stop[1] })),
  });

  summaryEl.innerHTML = nearby.length
    ? `<strong>${nearby.length}</strong> paragens · <strong>${nearbyLines.length}</strong> linhas`
    : `Nenhuma paragem da Carris Metropolitana neste raio.<br><small>Aumenta o raio ou escolhe outro ponto. A Carris (cidade de Lisboa) e o Metro ainda não estão incluídos.</small>`;
  renderList();

  // traçados: carregados por linha, só quando precisos
  const token = ++renderToken;
  const features: GeoJSON.Feature[] = [];
  await Promise.all(
    nearbyLines.flatMap(({ line, patterns }) =>
      patterns.map(async ([patternId]) => {
        const coords = await feed.shape(line, patternId);
        if (coords) features.push(lineFeature(coords, { line: line.id, color: line.color }));
      }),
    ),
  );
  if (token !== renderToken) return; // chegou um update mais recente entretanto
  // as linhas mais próximas ficam por cima
  const rank = new Map(nearbyLines.map((n, i) => [n.line.id, i]));
  features.sort((a, b) => rank.get(b.properties!.line)! - rank.get(a.properties!.line)!);
  (map.getSource("routes") as GeoJSONSource).setData({ type: "FeatureCollection", features });
  applyLineStyles();
  if (fitNext && features.length) {
    fitNext = false;
    fitFeatures(features);
  }
}

function fitFeatures(features: GeoJSON.Feature[]) {
  const bounds = new maplibregl.LngLatBounds();
  for (const f of features) {
    for (const c of (f.geometry as GeoJSON.LineString).coordinates) bounds.extend(c as LngLat);
  }
  if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 60, maxZoom: 15 });
}

function renderList() {
  linesEl.replaceChildren(
    ...nearbyLines.map(({ line, patterns, nearest }) => {
      const li = document.createElement("li");
      li.dataset.line = line.id;
      li.classList.toggle("focus", state.focus === line.id);
      li.classList.toggle("dim", !!state.focus && state.focus !== line.id);
      const heads = [...new Set(patterns.map((p) => p[2]).filter(Boolean))];
      li.innerHTML = `
        ${badge(line)}
        <div class="info">
          <div class="name">${esc(line.name)}</div>
          <div class="meta">a ${formatDistance(nearest)}${heads.length ? ` · ${heads.map((h) => `→ ${esc(h)}`).join(" · ")}` : ""}</div>
        </div>`;
      li.addEventListener("click", () => setFocus(line.id));
      li.addEventListener("mouseenter", () => setHover(line.id));
      li.addEventListener("mouseleave", () => setHover(null));
      return li;
    }),
  );
}

function applyLineStyles() {
  if (!map.getLayer("routes")) return;
  const { focus, hover } = state;
  map.setPaintProperty(
    "routes",
    "line-opacity",
    focus ? ["case", ["==", ["get", "line"], focus], 1, 0.12] : hover ? ["case", ["==", ["get", "line"], hover], 1, 0.35] : 0.85,
  );
  map.setPaintProperty("routes-casing", "line-opacity", focus || hover ? 0.3 : 0.9);
  map.setFilter("routes-hl", ["==", ["get", "line"], hover ?? focus ?? ""]);
}

function fitLine(lineId: string) {
  const src = map.getSource("routes") as GeoJSONSource;
  void src.getData().then((data) =>
    fitFeatures((data as GeoJSON.FeatureCollection).features.filter((f) => f.properties?.line === lineId)),
  );
}

function showStopPopup(stopId: string) {
  const stop = feed.index.stops.find((s) => s[0] === stopId) as Stop;
  const lines = feed
    .linesOfStop(stop)
    .sort((a, b) => a.id.localeCompare(b.id, "pt", { numeric: true }));
  stopPopup
    .setLngLat([stop[3], stop[2]])
    .setHTML(
      `<div class="stop-popup"><strong>${esc(stop[1])}</strong><small>#${esc(stop[0])}</small>
       <div class="badges">${lines.map(badge).join("")}</div></div>`,
    )
    .addTo(map);
}

function addLayers() {
  const empty: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
  for (const id of ["radius", "all-stops", "near-stops", "routes"]) {
    map.addSource(id, { type: "geojson", data: empty });
  }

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
    paint: { "line-color": "#fff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 15, 7] },
  });
  map.addLayer({
    id: "routes",
    type: "line",
    source: "routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 15, 4],
    },
  });
  map.addLayer({
    id: "routes-hl",
    type: "line",
    source: "routes",
    filter: ["==", ["get", "line"], ""],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 15, 8],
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

function point(lon: number, lat: number, properties: Record<string, unknown>): GeoJSON.Feature {
  return { type: "Feature", properties, geometry: { type: "Point", coordinates: [lon, lat] } };
}

function lineFeature(coordinates: LngLat[], properties: Record<string, unknown>): GeoJSON.Feature {
  return { type: "Feature", properties, geometry: { type: "LineString", coordinates } };
}

function badge(line: Line): string {
  return `<span class="badge" style="background:${line.color};color:${line.textColor}">${esc(line.id)}</span>`;
}

function lineLabel(line: Line): string {
  return `${badge(line)} ${esc(line.name)}`;
}

function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0).replace(".", ",")} km`;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
