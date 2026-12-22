// Maps: the world map with a highlighted country, the Germany map and the
// interactive world map for "Land → Karte".

import { SVG_NS, el, load } from './util.js';

let worldSvg = null;
export async function worldMap(item) {
  const world = await load('world');
  if (!worldSvg) {
    worldSvg = document.createElementNS(SVG_NS, 'svg');
    worldSvg.classList.add('map');
    worldSvg.setAttribute('role', 'img');
    worldSvg.setAttribute('aria-label', 'Weltkarte mit markiertem Land');
    const paths = world.background.map((d) => `<path d="${d}"/>`);
    for (const [id, c] of Object.entries(world.countries)) paths.push(`<path data-id="${id}" d="${c.path}"/>`);
    worldSvg.innerHTML = paths.join('') + '<circle class="marker" r="0"/>';
  }
  worldSvg.querySelector('.target')?.classList.remove('target');
  const target = worldSvg.querySelector(`[data-id="${item.id}"]`);
  target.classList.add('target');
  target.parentNode.appendChild(target); // draw on top of neighbours
  worldSvg.appendChild(worldSvg.querySelector('.marker'));

  // Zoom to the country with enough surroundings to recognise the region.
  const [x0, y0, x1, y1] = world.countries[item.id].bounds;
  const size = Math.max(x1 - x0, (y1 - y0) * 4 / 3) * 2.2;
  const w = Math.min(world.width, Math.max(size, 260));
  const h = w * 3 / 4;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const vx = Math.min(Math.max(cx - w / 2, 0), world.width - w);
  const vy = Math.min(Math.max(cy - h / 2, 0), Math.max(world.height - h, 0));
  worldSvg.setAttribute('viewBox', `${vx} ${vy} ${w} ${h}`);

  // Tiny countries get a circle so they are visible at all.
  const marker = worldSvg.querySelector('.marker');
  const tiny = Math.max(x1 - x0, y1 - y0) < w / 40;
  marker.setAttribute('cx', cx);
  marker.setAttribute('cy', cy);
  marker.setAttribute('r', tiny ? w / 25 : 0);
  return worldSvg;
}

// Highlights a Bundesland (state) and/or marks a city (city) on the Germany map.
let germanySvg = null;
export async function germanyMap({ state, city } = {}) {
  const germany = await load('germany');
  if (!germanySvg) {
    germanySvg = document.createElementNS(SVG_NS, 'svg');
    germanySvg.classList.add('map', 'germany');
    germanySvg.setAttribute('viewBox', `0 0 ${germany.width} ${germany.height}`);
    germanySvg.setAttribute('role', 'img');
    germanySvg.setAttribute('aria-label', 'Deutschlandkarte mit markiertem Bundesland');
    germanySvg.innerHTML =
      germany.states.map((s) => `<path data-id="${s.id}" d="${s.path}"/>`).join('') +
      '<circle class="city-pulse" r="0"/><circle class="city-dot" r="0"/>';
  }
  germanySvg.setAttribute('aria-label', city ? 'Deutschlandkarte mit markierter Stadt' : 'Deutschlandkarte mit markiertem Bundesland');
  germanySvg.querySelector('.target')?.classList.remove('target');
  if (state) germanySvg.querySelector(`[data-id="${state}"]`).classList.add('target');
  germanySvg.classList.toggle('with-city', Boolean(city));
  for (const node of germanySvg.querySelectorAll('circle')) {
    node.setAttribute('cx', city?.x ?? 0);
    node.setAttribute('cy', city?.y ?? 0);
    node.setAttribute('r', city ? (node.classList.contains('city-dot') ? 16 : 34) : 0);
  }
  return germanySvg;
}

// --- Interactive world map ("Land → Karte") ----------------------------------
// One finger pans, two fingers (or the mouse wheel) zoom, a tap answers.

const TAP_SLOP_PX = 10; // finger movement that still counts as a tap
const TINY_TAP_RADIUS_PX = 11; // tap circle drawn around countries too small to hit
const COAST_TOLERANCE_PX = 12; // a tap just off the coast still picks the nearest country
const MIN_VIEW_WIDTH = 12; // map units, i.e. roughly 160x zoom
const TINY_CIRCLES_MAX_VIEW = 600; // tap circles only appear once zoomed in, else they pile up

// onConfirm(id) is called when the player confirms a country; canTap() says
// whether the map currently accepts answers.
let pickMap = null;
export async function pickerMap({ onConfirm, canTap }) {
  if (pickMap) return pickMap;
  const world = await load('world');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.classList.add('map', 'pick');
  svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', 'Weltkarte: wischen zum Verschieben, mit zwei Fingern zoomen, Land antippen');
  const countries = Object.entries(world.countries);
  const tiny = countries.filter(([, c]) => Math.max(c.bounds[2] - c.bounds[0], c.bounds[3] - c.bounds[1]) < 10);
  svg.innerHTML =
    world.background.map((d) => `<path class="bg" d="${d}"/>`).join('') +
    countries.map(([id, c]) => `<path data-id="${id}" d="${c.path}"/>`).join('') +
    tiny.map(([id, c]) => `<circle class="tiny" data-id="${id}" cx="${(c.bounds[0] + c.bounds[2]) / 2}" cy="${(c.bounds[1] + c.bounds[3]) / 2}" r="0"/>`).join('');
  const circles = [...svg.querySelectorAll('circle.tiny')].map((node) => {
    const [x0, y0, x1, y1] = world.countries[node.dataset.id].bounds;
    return { node, size: Math.max(x1 - x0, y1 - y0) };
  });

  const zoomButtons = el(
    'div',
    { className: 'zoom-buttons' },
    el('button', { type: 'button', className: 'icon-button', textContent: '+', ariaLabel: 'Hineinzoomen', onclick: () => zoomBy(1 / 2) }),
    el('button', { type: 'button', className: 'icon-button', textContent: '−', ariaLabel: 'Herauszoomen', onclick: () => zoomBy(2) }),
    el('button', { type: 'button', className: 'icon-button', textContent: '⤢', ariaLabel: 'Ganze Welt zeigen', onclick: () => animateTo(fullView()) }),
  );
  // A tap only selects; OK (or the timer running out) checks the selection,
  // so a slip of the finger doesn't cost a life.
  const confirmButton = el('button', { type: 'button', className: 'primary confirm', textContent: 'OK', disabled: true, onclick: () => confirmSelection() });
  const hint = el('div', { className: 'pick-hint', textContent: 'Land antippen, dann mit OK bestätigen' });
  const node = el('div', { className: 'pick-wrap' }, el('div', { className: 'pick-map' }, svg, zoomButtons), el('div', { className: 'pick-actions' }, hint, confirmButton));
  let selected = null;
  function select(id) {
    for (const n of svg.querySelectorAll('.selected')) n.classList.remove('selected');
    selected = id;
    if (id) {
      for (const n of svg.querySelectorAll(`[data-id="${id}"]`)) {
        n.classList.add('selected');
        n.parentNode.appendChild(n);
      }
      for (const c of svg.querySelectorAll('circle.tiny')) svg.appendChild(c);
    }
    confirmButton.disabled = !id;
  }
  function confirmSelection() {
    if (!canTap() || !selected) return;
    confirmButton.disabled = true;
    onConfirm(selected);
  }

  // The view is the visible map rectangle; its aspect ratio always matches the element.
  let view = { x: 0, y: 0, w: world.width };
  const aspect = () => (svg.clientHeight || 1) / (svg.clientWidth || 1);
  const scale = () => (svg.clientWidth || 1) / view.w; // screen px per map unit

  function fullView() {
    const w = Math.max(world.width, world.height / aspect());
    return { x: (world.width - w) / 2, y: (world.height - w * aspect()) / 2, w };
  }
  function clamp(v) {
    const full = fullView();
    const w = Math.min(Math.max(v.w, MIN_VIEW_WIDTH), full.w);
    const h = w * aspect();
    // Keep the view's centre over the map.
    const cx = Math.min(Math.max(v.x + w / 2, Math.min(w / 2, world.width / 2)), Math.max(world.width - w / 2, world.width / 2));
    const cy = Math.min(Math.max(v.y + h / 2, Math.min(h / 2, world.height / 2)), Math.max(world.height - h / 2, world.height / 2));
    return { x: cx - w / 2, y: cy - h / 2, w };
  }

  let frame = 0;
  function render() {
    frame = 0;
    svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.w * aspect()}`);
    const s = scale();
    const zoomedIn = view.w <= TINY_CIRCLES_MAX_VIEW;
    for (const c of circles) {
      // Once a country is big enough to hit on its own, its helper circle goes away.
      const show = zoomedIn && c.size * s < TINY_TAP_RADIUS_PX * 2;
      c.node.setAttribute('r', show ? TINY_TAP_RADIUS_PX / s : 0);
    }
  }
  function setView(v) {
    view = clamp(v);
    frame ||= requestAnimationFrame(render);
  }

  function toMap(clientX, clientY) {
    const r = svg.getBoundingClientRect();
    return { x: view.x + (clientX - r.left) / scale(), y: view.y + (clientY - r.top) / scale() };
  }
  // Zooms by factor (<1 = in) keeping the map point under (clientX, clientY) in place.
  function zoomAt(factor, clientX, clientY, base = view) {
    const r = svg.getBoundingClientRect();
    const s = (svg.clientWidth || 1) / base.w;
    const px = base.x + (clientX - r.left) / s;
    const py = base.y + (clientY - r.top) / s;
    const w = Math.min(Math.max(base.w * factor, MIN_VIEW_WIDTH), fullView().w);
    const k = w / base.w;
    return { x: px - (px - base.x) * k, y: py - (py - base.y) * k, w };
  }
  function zoomBy(factor) {
    const r = svg.getBoundingClientRect();
    animateTo(clamp(zoomAt(factor, r.left + r.width / 2, r.top + r.height / 2)));
  }

  let animation = 0;
  function animateTo(target, ms = 350) {
    cancelAnimationFrame(animation);
    const from = view;
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / ms);
      const e = 1 - (1 - t) ** 3;
      // Interpolate the zoom geometrically so it feels even.
      const w = from.w * (target.w / from.w) ** e;
      const fcx = from.x + from.w / 2, fcy = from.y + (from.w * aspect()) / 2;
      const tcx = target.x + target.w / 2, tcy = target.y + (target.w * aspect()) / 2;
      const cx = fcx + (tcx - fcx) * e, cy = fcy + (tcy - fcy) * e;
      view = { x: cx - w / 2, y: cy - (w * aspect()) / 2, w };
      render();
      if (t < 1) animation = requestAnimationFrame(step);
    };
    animation = requestAnimationFrame(step);
  }

  // Which country is at this screen point? Small misses next to a coast count
  // for the closest country, so fingers don't have to be pixel-perfect.
  function countryAt(clientX, clientY) {
    const hit = (x, y) => {
      const target = document.elementFromPoint(x, y);
      return target && svg.contains(target) ? target.dataset.id : undefined;
    };
    const direct = hit(clientX, clientY);
    if (direct) return direct;
    for (const radius of [COAST_TOLERANCE_PX / 2, COAST_TOLERANCE_PX]) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const id = hit(clientX + Math.cos(a) * radius, clientY + Math.sin(a) * radius);
        if (id) return id;
      }
    }
    return undefined;
  }

  // --- Gestures ---
  const pointers = new Map();
  let gesture = null;
  function startGesture() {
    const pts = [...pointers.values()];
    if (pts.length === 1) {
      gesture = { type: 'pan', start: pts[0], base: view, tap: gesture?.type !== 'pinch' && !gesture?.moved };
    } else if (pts.length >= 2) {
      const [a, b] = pts;
      gesture = { type: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, base: view };
    }
  }
  svg.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cancelAnimationFrame(animation);
    svg.setPointerCapture(e.pointerId);
    const first = pointers.size === 0;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (first) gesture = null;
    startGesture();
  });
  svg.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !gesture) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.values()];
    if (gesture.type === 'pan') {
      const dx = pts[0].x - gesture.start.x;
      const dy = pts[0].y - gesture.start.y;
      if (Math.hypot(dx, dy) > TAP_SLOP_PX) gesture.tap = false;
      if (gesture.tap) return;
      const s = (svg.clientWidth || 1) / gesture.base.w;
      setView({ x: gesture.base.x - dx / s, y: gesture.base.y - dy / s, w: gesture.base.w });
    } else if (pts.length >= 2) {
      const [a, b] = pts;
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      // Zoom around the starting midpoint, then follow the fingers' movement.
      const zoomed = zoomAt(gesture.dist / dist, gesture.mid.x, gesture.mid.y, gesture.base);
      const s = (svg.clientWidth || 1) / zoomed.w;
      setView({ x: zoomed.x - (mid.x - gesture.mid.x) / s, y: zoomed.y - (mid.y - gesture.mid.y) / s, w: zoomed.w });
    }
  });
  const release = (e) => {
    if (!pointers.has(e.pointerId)) return;
    const wasTap = e.type === 'pointerup' && pointers.size === 1 && gesture?.type === 'pan' && gesture.tap;
    pointers.delete(e.pointerId);
    if (wasTap) onTap(e.clientX, e.clientY);
    if (pointers.size) {
      // Lifting one finger of a pinch continues as a pan, never as a tap.
      gesture = { type: 'pinch' };
      startGesture();
    }
  };
  svg.addEventListener('pointerup', release);
  svg.addEventListener('pointercancel', release);
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    cancelAnimationFrame(animation);
    setView(zoomAt(Math.exp(e.deltaY * 0.002), e.clientX, e.clientY));
  }, { passive: false });
  // Safari fires its own gesture events for pinches; keep it from zooming the page.
  svg.addEventListener('gesturestart', (e) => e.preventDefault());
  new ResizeObserver(() => setView(view)).observe(svg);

  function onTap(clientX, clientY) {
    if (!canTap()) return;
    const id = countryAt(clientX, clientY);
    if (!id) {
      // Water or an area that isn't part of the quiz: no penalty, just a hint.
      const p = toMap(clientX, clientY);
      const ring = document.createElementNS(SVG_NS, 'circle');
      ring.classList.add('miss');
      ring.setAttribute('cx', p.x);
      ring.setAttribute('cy', p.y);
      ring.setAttribute('r', 14 / scale());
      svg.appendChild(ring);
      setTimeout(() => ring.remove(), 400);
      return;
    }
    select(id);
  }

  pickMap = {
    node,
    reset() {
      cancelAnimationFrame(animation);
      for (const n of svg.querySelectorAll('.correct, .wrong')) n.classList.remove('correct', 'wrong');
      select(null);
      svg.querySelectorAll('circle.miss').forEach((n) => n.remove());
      pointers.clear();
      gesture = null;
      // Layout may not exist yet on the very first question.
      requestAnimationFrame(() => setView(fullView()));
      setView(fullView());
    },
    // Colours the right (and a wrongly tapped) country and flies to the answer.
    // What the timer submits when it runs out.
    get selection() {
      return selected;
    },
    reveal(targetId, chosenId) {
      confirmButton.disabled = true;
      for (const n of svg.querySelectorAll('.selected')) n.classList.remove('selected');
      const mark = (id, cls) => {
        for (const n of svg.querySelectorAll(`[data-id="${id}"]`)) {
          n.classList.add(cls);
          n.parentNode.appendChild(n);
        }
      };
      if (chosenId && chosenId !== targetId) mark(chosenId, 'wrong');
      mark(targetId, 'correct');
      for (const c of svg.querySelectorAll('circle.tiny')) svg.appendChild(c);
      if (chosenId === targetId) return;
      // Frame the right answer, and the wrong tap too so both are visible.
      const boxes = [targetId, chosenId].filter((id) => world.countries[id]).map((id) => world.countries[id].bounds);
      const x0 = Math.min(...boxes.map((b) => b[0])), y0 = Math.min(...boxes.map((b) => b[1]));
      const x1 = Math.max(...boxes.map((b) => b[2])), y1 = Math.max(...boxes.map((b) => b[3]));
      const w = Math.max((x1 - x0) * 1.6, ((y1 - y0) * 1.6) / aspect(), 120);
      animateTo(clamp({ x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - (w * aspect()) / 2, w }), 600);
    },
  };
  return pickMap;
}
