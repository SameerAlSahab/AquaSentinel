// Background map tiles for the Map page.
// Every provider below is free and needs no API key. They are tried in order; if one does not
// load within a few seconds (blocked network, provider down, rate limit) the next one takes over.
// The operator can also pick one by hand. The area outlines never depend on any of these servers.

const ON_LOCALHOST = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);

// dark: URL used in dark mode, or null when the provider has no dark style (then we invert it in CSS).
export const PROVIDERS = [
  {
    id: 'esri-grey', name: 'Esri grey canvas',
    light: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    dark: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    labelsLight: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    labelsDark: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    opts: { maxNativeZoom: 16, attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors' },
  },
  {
    id: 'carto', name: 'CARTO',
    light: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    dark: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    opts: { subdomains: 'abcd', maxNativeZoom: 19, attribution: '&copy; OpenStreetMap contributors &copy; CARTO' },
  },
  {
    id: 'stadia', name: 'Stadia / Stamen toner', localOnly: true,
    light: 'https://tiles.stadiamaps.com/tiles/stamen_toner_lite/{z}/{x}/{y}{r}.png',
    dark: 'https://tiles.stadiamaps.com/tiles/stamen_toner/{z}/{x}/{y}{r}.png',
    opts: { maxNativeZoom: 20, attribution: '&copy; Stadia Maps &copy; Stamen Design &copy; OpenMapTiles &copy; OpenStreetMap contributors' },
  },
  {
    id: 'esri-street', name: 'Esri streets',
    light: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', dark: null,
    opts: { maxNativeZoom: 19, attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, USGS, &copy; OpenStreetMap contributors' },
  },
  {
    id: 'esri-topo', name: 'Esri topographic',
    light: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', dark: null,
    opts: { maxNativeZoom: 19, attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, USGS, &copy; OpenStreetMap contributors' },
  },
  {
    id: 'osm', name: 'OpenStreetMap',
    light: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', dark: null,
    opts: { maxNativeZoom: 19, attribution: '&copy; OpenStreetMap contributors' },
  },
  {
    id: 'osm-de', name: 'OpenStreetMap Germany',
    light: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png', dark: null,
    opts: { maxNativeZoom: 18, attribution: '&copy; OpenStreetMap contributors' },
  },
  {
    id: 'osm-fr', name: 'OpenStreetMap France',
    light: 'https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', dark: null,
    opts: { subdomains: 'abc', maxNativeZoom: 19, attribution: '&copy; OpenStreetMap France &copy; OpenStreetMap contributors' },
  },
  {
    id: 'osm-hot', name: 'Humanitarian (HOT)',
    light: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', dark: null,
    opts: { subdomains: 'abc', maxNativeZoom: 19, attribution: '&copy; OpenStreetMap contributors, tiles by Humanitarian OpenStreetMap Team, hosted by OpenStreetMap France' },
  },
  {
    id: 'cyclosm', name: 'CyclOSM',
    light: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png', dark: null,
    opts: { subdomains: 'abc', maxNativeZoom: 20, attribution: 'CyclOSM, hosted by OpenStreetMap France &copy; OpenStreetMap contributors' },
  },
  {
    id: 'opentopo', name: 'OpenTopoMap',
    light: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', dark: null,
    opts: { subdomains: 'abc', maxNativeZoom: 17, attribution: '&copy; OpenStreetMap contributors, SRTM | style &copy; OpenTopoMap (CC-BY-SA)' },
  },
  {
    id: 'memomaps', name: 'ÖPNVKarte (memomaps)',
    light: 'https://tileserver.memomaps.de/tilegen/{z}/{x}/{y}.png', dark: null,
    opts: { maxNativeZoom: 18, attribution: 'Map memomaps.de CC-BY-SA, map data &copy; OpenStreetMap contributors' },
  },
];

const KEY = 'aqs_tiles';
const WAIT_MS = 6000; // a provider that shows no tile in this time is skipped
const MAX_ERRORS = 6; // ... or one that fails this many tiles before showing any

let lastGood = null; // the provider that worked last, tried first after the page redraws

export function savedChoice() {
  try { return localStorage.getItem(KEY) || 'auto'; } catch { return 'auto'; }
}
function saveChoice(v) {
  try { localStorage.setItem(KEY, v); } catch { /* storage blocked: choice lasts until reload */ }
}

export function usable() {
  return PROVIDERS.filter((p) => !p.localOnly || ON_LOCALHOST);
}

export function pickerOptions(selected) {
  const opt = (v, t) => `<option value="${v}" ${v === selected ? 'selected' : ''}>${t}</option>`;
  return opt('auto', 'Automatic (first one that loads)')
    + usable().map((p) => opt(p.id, p.name)).join('')
    + opt('none', 'None – outlines only');
}

// Order to try: the chosen one first (or the last one that worked), then the rest.
function order(choice) {
  const list = usable();
  const first = choice !== 'auto' ? choice : lastGood;
  const head = list.find((p) => p.id === first);
  return head ? [head, ...list.filter((p) => p !== head)] : list;
}

// Adds a basemap to a Leaflet map and keeps switching until one loads.
// status(text) is called with a short human line each time something changes.
export function attachBasemap(L, lmap, { dark, status }) {
  const box = lmap.getContainer();
  let layers = [];
  let timer = null;
  let run = 0; // bumps on every switch so stale events from an old layer are ignored

  const alive = () => document.body.contains(box);
  const clear = () => {
    clearTimeout(timer);
    layers.forEach((l) => lmap.removeLayer(l));
    layers = [];
  };
  const blank = (text) => {
    clear();
    box.classList.add('notiles');
    box.classList.remove('tiles-invert');
    status(text);
  };

  function tryFrom(queue, failed) {
    const id = ++run;
    clear();
    if (!queue.length) {
      blank(`No map tiles could load on this network${failed.length ? ` (tried ${failed.length})` : ''}. The areas are drawn on a plain grid instead.`);
      return;
    }
    const p = queue[0];
    const url = dark && p.dark ? p.dark : p.light;
    const opts = { ...p.opts, maxZoom: 19 };
    const base = L.tileLayer(url, { ...opts, zIndex: 1 });
    layers.push(base);
    const labelsUrl = dark ? p.labelsDark : p.labelsLight;
    if (labelsUrl) layers.push(L.tileLayer(labelsUrl, { ...opts, zIndex: 2, attribution: '' }));
    box.classList.remove('notiles');
    box.classList.toggle('tiles-invert', Boolean(dark && !p.dark));
    status(failed.length ? `${failed[failed.length - 1]} did not load – trying ${p.name}…` : `Loading ${p.name}…`);

    let ok = 0;
    let errs = 0;
    let streak = 0;
    const next = () => {
      if (id !== run || !alive()) return;
      tryFrom(queue.slice(1), [...failed, p.name]);
    };
    base.on('tileload', () => {
      if (id !== run) return;
      ok += 1;
      streak = 0;
      if (ok === 1) {
        clearTimeout(timer);
        lastGood = p.id;
        status(`Map tiles: ${p.name}${failed.length ? ` (skipped ${failed.join(', ')})` : ''}`);
      }
    });
    base.on('tileerror', () => {
      if (id !== run) return;
      errs += 1;
      streak += 1;
      // never loaded anything, or worked and then got cut off (rate limit, network drop)
      if ((ok === 0 && errs >= MAX_ERRORS) || streak >= 16) next();
    });
    timer = setTimeout(() => { if (ok === 0) next(); }, WAIT_MS);
    layers.forEach((l) => l.addTo(lmap));
  }

  function set(choice) {
    if (choice === 'none') { run += 1; blank('Map tiles are switched off – outlines only.'); return; }
    tryFrom(order(choice), []);
  }

  return {
    set,
    choose(choice) { saveChoice(choice); if (choice === 'auto') lastGood = null; set(choice); },
  };
}
