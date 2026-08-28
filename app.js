/* =========================================================
   Flood & Building Exposure Dashboard — Nepal
   flood-layer84 and building are real vector fill layers, so
   we do a proper turf.js buffer + point-in-polygon analysis
   instead of sampling raster pixels. s4219284-4acrco is the
   base photo/satellite raster and sits underneath everything.
   ========================================================= */

mapboxgl.accessToken = "pk.eyJ1IjoiczQyMTkyODQiLCJhIjoiY21vZ2pvZ3J6MHp1NTJwb2twYWtpeHdzYyJ9.W5RlO10Lr3bIrfe7rg2Y6Q";

const PUBLISHED_STYLE = "mapbox://styles/s4219284/cmtcgqlqq001n01sl5j6o34dd";

const DEFAULT_VIEW = {
  center: [85.1832, 27.9737], // Kathmandu, Nepal — adjust to your AOI centroid
  zoom: 14,
  pitch: 45,
  bearing: -17.6
};

const BUFFER_METERS = 10;

const map = new mapboxgl.Map({
  container: "map",
  style: PUBLISHED_STYLE,
  center: DEFAULT_VIEW.center,
  zoom: DEFAULT_VIEW.zoom,
  pitch: DEFAULT_VIEW.pitch,
  bearing: DEFAULT_VIEW.bearing,
  antialias: true // smoother edges on extruded building walls
});

map.addControl(new mapboxgl.NavigationControl({ showCompass: true, visualizePitch: true }), "top-right");
map.addControl(new mapboxgl.ScaleControl({ maxWidth: 120, unit: "metric" }), "bottom-right");

/* ---------- DOM refs ---------- */
const connDot = document.getElementById("connDot");
const connText = document.getElementById("connText");
const layerListEl = document.getElementById("layerList");
const coordEl = document.getElementById("lngLat");
const zoomEl = document.getElementById("zoomLevel");
const inspector = document.getElementById("inspector");
const inspectorTitle = document.getElementById("inspectorTitle");
const inspectorBody = document.getElementById("inspectorBody");
const inspectorClose = document.getElementById("inspectorClose");

const sumTotal = document.getElementById("sumTotal");
const sumFlood = document.getElementById("sumFlood");
const sumBuffer = document.getElementById("sumBuffer");
const sumSafe = document.getElementById("sumSafe");
const calcNote = document.getElementById("calcNote");
const recalcBtn = document.getElementById("recalcBtn");

/* ---------- Identify the real layers from the published style ---------- */
const FLOOD_MATCH = /flood/i;
const BUILDING_MATCH = /building/i;

let floodLayerId = null;
let buildingLayerId = null;
let photoLayerId = null; // the base raster ("s4219284-4acrco")

function discoverLayers() {
  const layers = map.getStyle().layers;
  layers.forEach(l => {
    if (l.type === "raster" && !photoLayerId) photoLayerId = l.id;
    if (FLOOD_MATCH.test(l.id) && !floodLayerId) floodLayerId = l.id;
    if (BUILDING_MATCH.test(l.id) && !buildingLayerId) buildingLayerId = l.id;
  });
}

function getSourceInfo(layerId) {
  const layer = map.getStyle().layers.find(l => l.id === layerId);
  if (!layer) return null;
  return { source: layer.source, sourceLayer: layer["source-layer"] };
}

/* Layers stacked above the photo layer, in on-screen (top-most-last) order */
function layersAbovePhoto() {
  const layers = map.getStyle().layers;
  const idx = layers.findIndex(l => l.id === photoLayerId);
  if (idx === -1) return layers.filter(l => l.type !== "background");
  return layers.slice(idx + 1).filter(l => l.id);
}

/* ---------- Boot ---------- */
map.on("load", () => {
  connDot.classList.add("live");
  connText.textContent = "Style loaded";
  discoverLayers();
  if (photoLayerId) map.setLayoutProperty(photoLayerId, "visibility", "none"); // off by default
  buildLayerPanel();
  runClassification();
});

map.on("error", (e) => {
  connDot.classList.remove("live");
  connText.textContent = "Map error — see console";
  console.error("Mapbox error:", e && e.error ? e.error.message : e);
});

/* ---------- Layer panel: toggles only for layers above the photo layer ---------- */
function buildLayerPanel() {
  const layers = layersAbovePhoto();
  layerListEl.innerHTML = "";

  // Raster basemap toggle — off by default, user switches it on manually
  if (photoLayerId) {
    const photoRow = document.createElement("div");
    photoRow.className = "layer-row";
    photoRow.innerHTML = `
      <div class="layer-row-top">
        <label class="layer-name">
          <span class="dot" style="background:var(--ink-faint)"></span>
          <span><span class="label">${prettify(photoLayerId)}</span><small>raster basemap</small></span>
        </label>
        <label class="switch">
          <input type="checkbox" data-layer="${photoLayerId}" />
          <span class="track"><span class="thumb"></span></span>
        </label>
      </div>
    `;
    layerListEl.appendChild(photoRow);
  }
  
  layers.forEach(layer => {
    const isBuilding = layer.id === buildingLayerId;
    const isFlood = layer.id === floodLayerId;
    const dotColor = isFlood ? "var(--flood-red)" : isBuilding ? "var(--safe-fill)" : "var(--ink-faint)";
    const kindLabel = isFlood ? "flood extent" : isBuilding ? "buildings (classified)" : layer.type;

    const row = document.createElement("div");
    row.className = "layer-row";
    row.innerHTML = `
      <div class="layer-row-top">
        <label class="layer-name">
          <span class="dot" style="background:${dotColor}"></span>
          <span><span class="label">${prettify(layer.id)}</span><small>${kindLabel}</small></span>
        </label>
        <label class="switch">
          <input type="checkbox" data-layer="${layer.id}" checked />
          <span class="track"><span class="thumb"></span></span>
        </label>
      </div>
    `;
    layerListEl.appendChild(row);
  });

  // Synthetic toggle: the 10 m buffer ring we compute ourselves
  const bufferRow = document.createElement("div");
  bufferRow.className = "layer-row";
  bufferRow.innerHTML = `
    <div class="layer-row-top">
      <label class="layer-name">
        <span class="dot" style="background:var(--buffer-orange)"></span>
        <span><span class="label">10 m buffer zone</span><small>computed</small></span>
      </label>
      <label class="switch">
        <input type="checkbox" data-layer="buffer-zone-ring-layer" checked />
        <span class="track"><span class="thumb"></span></span>
      </label>
    </div>
  `;
  layerListEl.appendChild(bufferRow);

  layerListEl.querySelectorAll("input[type='checkbox'][data-layer]").forEach(input => {
    input.addEventListener("change", (e) => {
      const id = e.target.getAttribute("data-layer");
      const visible = e.target.checked ? "visible" : "none";

      if (id === buildingLayerId) {
        // building toggle controls the three classified sub-layers as a group
        ["classified-flood-layer", "classified-buffer-layer", "classified-safe-layer"].forEach(lid => {
          if (map.getLayer(lid)) map.setLayoutProperty(lid, "visibility", visible);
        });
      } else if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", visible);
      }
    });
  });
}

function prettify(id) {
  const s = id.replace(/[_-]/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ---------- 3D: derive an extrusion height per building ---------- */
const DEFAULT_BUILDING_HEIGHT = 8; // meters, used when no height/levels attribute exists

function buildingHeight(feature) {
  const p = feature.properties || {};
  const h = parseFloat(p.height ?? p.render_height ?? p.Height ?? p.HEIGHT);
  if (!isNaN(h) && h > 0) return h;

  const levels = parseFloat(p.levels ?? p["building:levels"] ?? p.building_levels ?? p.Levels);
  if (!isNaN(levels) && levels > 0) return levels * 3; // ~3 m per storey

  return DEFAULT_BUILDING_HEIGHT;
}

/* ---------- Core classification: real vector buffer + point-in-polygon ---------- */
let classifying = false;

function runClassification() {
  if (classifying) return;
  if (!floodLayerId || !buildingLayerId) {
    calcNote.textContent = "Could not identify both a flood layer and a building layer in this style.";
    return;
  }

  const floodInfo = getSourceInfo(floodLayerId);
  const buildingInfo = getSourceInfo(buildingLayerId);
  if (!floodInfo || !buildingInfo) {
    calcNote.textContent = "Could not read source info for flood or building layers.";
    return;
  }

  classifying = true;
  calcNote.textContent = "Calculating…";

  requestAnimationFrame(() => {
    let floodFeatures, buildingFeatures;
    try {
      floodFeatures = map.querySourceFeatures(floodInfo.source, { sourceLayer: floodInfo.sourceLayer });
      buildingFeatures = map.querySourceFeatures(buildingInfo.source, { sourceLayer: buildingInfo.sourceLayer });
    } catch (e) {
      calcNote.textContent = "Could not query source features — check the flood/building layers exist.";
      classifying = false;
      return;
    }

    if (floodFeatures.length === 0) {
      calcNote.textContent = "No flood polygons loaded in the current view yet. Pan/zoom and Recalculate.";
      classifying = false;
      return;
    }

    // Buffer each flood polygon by 10 m, and build a "ring only" version
    // (buffer minus the original polygon) purely for a cleaner overlay.
    const bufferedPolys = [];
    const ringPolys = [];
    floodFeatures.forEach(f => {
      try {
        const buffered = turf.buffer(f, BUFFER_METERS, { units: "meters" });
        if (buffered) {
          bufferedPolys.push(buffered);
          try {
            const ring = turf.difference(turf.featureCollection([buffered, f]));
            ringPolys.push(ring || buffered);
          } catch (e) {
            ringPolys.push(buffered);
          }
        }
      } catch (e) { /* skip malformed geometry */ }
    });

    // Classify each building by its centroid
    const seen = new Set();
    const results = [];
    buildingFeatures.forEach(f => {
      const key = f.id !== undefined ? `id:${f.id}` : JSON.stringify(f.geometry.coordinates[0][0]);
      if (seen.has(key)) return;
      seen.add(key);

      let centroid;
      try {
        centroid = turf.centroid(f).geometry.coordinates;
      } catch (e) { return; }

      const pt = turf.point(centroid);
      let status = "safe";

      if (floodFeatures.some(poly => safeBooleanPointInPolygon(pt, poly))) {
        status = "flood";
      } else if (bufferedPolys.some(poly => safeBooleanPointInPolygon(pt, poly))) {
        status = "buffer";
      }

      if (!f.properties) f.properties = {};
      f.properties.__h = buildingHeight(f);

      results.push({ centroid, status, feature: f });
    });

    paintClassifiedBuildings(results);
    paintBufferRing(ringPolys);
    updateSummary(results);

    classifying = false;
    calcNote.textContent = `Based on ${results.length} building${results.length === 1 ? "" : "s"} and ${floodFeatures.length} flood polygon${floodFeatures.length === 1 ? "" : "s"} currently loaded. Pan/zoom and press Recalculate to cover more area.`;
  });
}

function safeBooleanPointInPolygon(pt, poly) {
  try {
    return turf.booleanPointInPolygon(pt, poly);
  } catch (e) {
    return false;
  }
}

/* ---------- Render: classified buildings (gray / red / orange) ---------- */
function paintClassifiedBuildings(results) {
  if (map.getLayer(buildingLayerId)) {
    map.setLayoutProperty(buildingLayerId, "visibility", "none");
  }

  const toFC = (status) => ({
    type: "FeatureCollection",
    features: results.filter(r => r.status === status).map(r => r.feature)
  });

  const specs = [
    { status: "safe", color: "#999791", outline: "#7c7a74" },   // gray, per request
    { status: "buffer", color: "#d98324", outline: "rgba(0,0,0,0.35)" },
    { status: "flood", color: "#c0392b", outline: "rgba(0,0,0,0.35)" }
  ];

  specs.forEach(({ status, color, outline }) => {
    const sourceId = `classified-${status}`;
    const layerId = `classified-${status}-layer`;
    const fc = toFC(status);

    if (map.getSource(sourceId)) {
      map.getSource(sourceId).setData(fc);
    } else {
      map.addSource(sourceId, { type: "geojson", data: fc });
      map.addLayer({
        id: layerId,
        type: "fill-extrusion",
        source: sourceId,
        paint: {
          "fill-extrusion-color": color,
          "fill-extrusion-height": ["coalesce", ["get", "__h"], DEFAULT_BUILDING_HEIGHT],
          "fill-extrusion-base": 0,
          "fill-extrusion-opacity": 0.9
        }
      });
    }
  });
}

/* ---------- Render: 10 m buffer ring around the flood extent ---------- */
function paintBufferRing(ringPolys) {
  const fc = { type: "FeatureCollection", features: ringPolys };
  const sourceId = "buffer-zone-ring";
  const layerId = "buffer-zone-ring-layer";

  if (map.getSource(sourceId)) {
    map.getSource(sourceId).setData(fc);
  } else {
    map.addSource(sourceId, { type: "geojson", data: fc });
    map.addLayer({
      id: layerId,
      type: "fill",
      source: sourceId,
      paint: { "fill-color": "#f38209ff", "fill-opacity": 0.25, "fill-outline-color": "#fd8504ff" }
    }, "classified-buffer-layer"); // keep it beneath the classified buildings
  }
}

/* ---------- Summary panel ---------- */
function updateSummary(results) {
  const total = results.length;
  const flood = results.filter(r => r.status === "flood").length;
  const buffer = results.filter(r => r.status === "buffer").length;
  const safe = results.filter(r => r.status === "safe").length;

  sumTotal.textContent = total;
  sumFlood.textContent = flood;
  sumBuffer.textContent = buffer;
  sumSafe.textContent = safe;
}

recalcBtn.addEventListener("click", runClassification);
map.on("moveend", () => {
  clearTimeout(map._reclassifyTimer);
  map._reclassifyTimer = setTimeout(runClassification, 500);
});

/* ---------- Coordinate / zoom readout ---------- */
map.on("mousemove", (e) => {
  coordEl.textContent = `lng ${e.lngLat.lng.toFixed(4)}, lat ${e.lngLat.lat.toFixed(4)}`;
});
map.on("move", () => { zoomEl.textContent = `zoom ${map.getZoom().toFixed(2)}`; });

document.getElementById("zoomIn").addEventListener("click", () => map.zoomIn());
document.getElementById("zoomOut").addEventListener("click", () => map.zoomOut());
document.getElementById("resetView").addEventListener("click", () => {
  map.flyTo({ center: DEFAULT_VIEW.center, zoom: DEFAULT_VIEW.zoom, pitch: DEFAULT_VIEW.pitch, bearing: DEFAULT_VIEW.bearing });
});

/* ---------- Feature inspector ---------- */
map.on("click", (e) => {
  const features = map.queryRenderedFeatures(e.point);
  const feature = features.find(f => f.layer && f.layer.type !== "background");
  if (!feature) { inspector.classList.add("hidden"); return; }

  inspectorTitle.textContent = feature.layer.id;
  const props = feature.properties || {};
  const keys = Object.keys(props);
  inspectorBody.innerHTML = keys.length === 0
    ? `<div class="inspector-row"><span class="k">No attributes</span></div>`
    : keys.slice(0, 20).map(k => `<div class="inspector-row"><span class="k">${k}</span><span class="v">${escapeHtml(String(props[k]))}</span></div>`).join("");
  inspector.classList.remove("hidden");
});
inspectorClose.addEventListener("click", () => inspector.classList.add("hidden"));
function escapeHtml(str) { return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }