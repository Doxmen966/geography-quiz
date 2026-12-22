// Small helpers shared by the modules of the app.

export const SVG_NS = 'http://www.w3.org/2000/svg';

export const $ = (id) => document.getElementById(id);

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) if (child != null) node.append(child);
  return node;
}

export function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const pickRandom = (list) => list[Math.floor(Math.random() * list.length)];

export const storage = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* private mode */ }
  },
};

const cache = {};
export function load(name) {
  cache[name] ??= fetch(`data/${name}.json`).then((r) => {
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return r.json();
  });
  return cache[name];
}

export function flagImg(iso2, alt = '') {
  return el('img', { className: 'flag', src: `flags/${iso2}.svg`, alt, draggable: false });
}

const populationFormat = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
export function formatPopulation(n) {
  if (n >= 1e9) return `${populationFormat.format(n / 1e9)} Mrd.`;
  if (n >= 1e6) return `${populationFormat.format(n / 1e6)} Mio.`;
  return new Intl.NumberFormat('de-DE').format(Math.round(n));
}
