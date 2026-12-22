// Question types ("kinds") and the game modes built from them.
//
// A kind turns one data item (a country, Bundesland or city) into a question:
//   { hint, prompt, layout, options: [{ id, content, label?, reveal? }], correctId, seconds?, review }
// layout is 'list' (four text buttons), 'flags' (2x2 flags), 'duel' (two big
// buttons) or 'map' (tap the country on the interactive world map).

import { el, flagImg, formatPopulation, load, pickRandom, shuffle } from './util.js';
import { germanyMap, worldMap } from './maps.js';

const text = (value, className = 'prompt-text') => el('div', { className, textContent: value });
const flagWithName = (c) => el('div', { className: 'prompt-flag-name' }, flagImg(c.iso2, 'Flagge'), text(c.name));

// --- Wrong answers -------------------------------------------------------------
// Easy questions get well-known wrong answers, harder ones look-alikes: the
// higher the level, the more similar (same region, close by, ...) they are.
const SIMILAR_POOL = { easy: Infinity, medium: 0.5, hard: 10, expert: 5 };

function pickWrong(candidates, { level, similarity, answerOf, correct, count = 3 }) {
  const seen = new Set([answerOf(correct)]);
  const unique = shuffle(candidates).filter((c) => {
    const key = answerOf(c);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let pool = unique;
  if (level === 'easy') {
    const known = unique.filter((c) => c.difficulty === 'easy' || c.difficulty === 'medium');
    if (known.length >= count) pool = known;
  } else {
    const ranked = [...unique].sort((a, b) => similarity(b) - similarity(a));
    const size = SIMILAR_POOL[level] < 1 ? Math.ceil(ranked.length * SIMILAR_POOL[level]) : SIMILAR_POOL[level];
    pool = ranked.slice(0, Math.max(size, count));
  }
  const picked = shuffle(pool).slice(0, count);
  for (const c of unique) {
    if (picked.length >= count) break;
    if (!picked.includes(c)) picked.push(c);
  }
  return picked;
}

const regionSimilarity = (item) => (c) => (c.subregion === item.subregion ? 2 : 0) + (c.region === item.region ? 1 : 0) + Math.random() * 0.5;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function countryWrong(ctx, item, answerOf, exclude = () => false) {
  const candidates = ctx.countries.filter((c) => c.id !== item.id && !exclude(c));
  return pickWrong(candidates, { level: item.difficulty, similarity: regionSimilarity(item), answerOf, correct: item });
}

const choice = (item, content, extra = {}) => ({ id: item.id, content, ...extra });

// --- Kinds ---------------------------------------------------------------------

export const KINDS = {
  flagToCountry: {
    data: 'countries',
    async build(item, ctx) {
      const options = [item, ...countryWrong(ctx, item, (c) => c.name)];
      return {
        hint: 'Welches Land hat diese Flagge?',
        prompt: flagImg(item.iso2, 'Flagge'),
        layout: 'list',
        options: options.map((c) => choice(c, c.name)),
        correctId: item.id,
        review: { flag: item.iso2, text: `Flagge von ${item.name}` },
      };
    },
  },

  countryToFlag: {
    data: 'countries',
    async build(item, ctx) {
      const options = [item, ...countryWrong(ctx, item, (c) => c.iso2)];
      return {
        hint: 'Welche Flagge gehört zu diesem Land?',
        prompt: text(item.name),
        layout: 'flags',
        options: options.map((c, i) => choice(c, flagImg(c.iso2), { label: `Flagge ${i + 1}`, reveal: c.name })),
        correctId: item.id,
        review: { flag: item.iso2, text: `Flagge von ${item.name}` },
      };
    },
  },

  countryToCapital: {
    data: 'countries',
    async build(item, ctx) {
      const options = [item, ...countryWrong(ctx, item, (c) => c.capital)];
      return {
        hint: 'Wie heißt die Hauptstadt?',
        prompt: flagWithName(item),
        layout: 'list',
        options: options.map((c) => choice(c, c.capital)),
        correctId: item.id,
        review: { flag: item.iso2, text: `${item.name}: ${item.capital}` },
      };
    },
  },

  capitalToCountry: {
    data: 'countries',
    async build(item, ctx) {
      const options = [item, ...countryWrong(ctx, item, (c) => c.name, (c) => c.capital === item.capital)];
      return {
        hint: 'Von welchem Land ist das die Hauptstadt?',
        prompt: text(item.capital),
        layout: 'list',
        options: options.map((c) => choice(c, c.name)),
        correctId: item.id,
        review: { flag: item.iso2, text: `${item.capital} → ${item.name}` },
      };
    },
  },

  mapToCountry: {
    data: 'countries',
    async build(item, ctx) {
      const options = [item, ...countryWrong(ctx, item, (c) => c.name)];
      return {
        hint: 'Welches Land ist markiert?',
        prompt: await worldMap(item),
        layout: 'list',
        options: options.map((c) => choice(c, c.name)),
        correctId: item.id,
        review: { flag: item.iso2, text: `Auf der Karte: ${item.name} (${item.subregion ?? item.region})` },
      };
    },
  },

  // Searching on a world map takes longer than picking one of four buttons.
  countryToMap: {
    data: 'countries',
    async build(item) {
      return {
        hint: 'Tippe das Land auf der Weltkarte an.',
        prompt: flagWithName(item),
        layout: 'map',
        options: [],
        correctId: item.id,
        seconds: 20,
        review: { flag: item.iso2, text: `${item.name} (${item.subregion ?? item.region})` },
      };
    },
  },

  neighbor: {
    data: 'countries',
    eligible: (item) => item.borders.length > 0,
    async build(item, ctx) {
      const neighbours = item.borders.map((id) => ctx.countryById.get(id));
      // On easy questions the right answer is a well-known neighbour if there is one.
      const known = neighbours.filter((c) => c.difficulty === 'easy' || c.difficulty === 'medium');
      const correct = pickRandom(item.difficulty === 'easy' && known.length ? known : neighbours);
      const wrong = countryWrong(ctx, item, (c) => c.name, (c) => item.borders.includes(c.id));
      return {
        hint: 'Welches Land ist ein Nachbarland?',
        prompt: flagWithName(item),
        layout: 'list',
        options: [correct, ...wrong].map((c) => choice(c, c.name)),
        correctId: correct.id,
        review: { flag: item.iso2, text: `Nachbarn von ${item.name}: ${neighbours.map((c) => c.name).sort((a, b) => a.localeCompare(b, 'de')).join(', ')}` },
      };
    },
  },

  // Which of two countries has more inhabitants? The closer the two, the harder.
  populationDuel: {
    data: 'countries',
    eligible: (item) => item.population > 0,
    async build(item, ctx) {
      const [min, max] = { easy: [4, Infinity], medium: [2, 4], hard: [1.3, 2], expert: [1, 1.3] }[item.difficulty];
      const ratio = (c) => Math.max(c.population, item.population) / Math.min(c.population, item.population);
      const others = ctx.countries.filter((c) => c.id !== item.id && c.population > 0 && c.population !== item.population);
      // Easy duels use well-known opponents, hard ones close neighbours in size.
      const preferKnown = item.difficulty === 'easy' || item.difficulty === 'medium';
      let pool = others.filter((c) => ratio(c) >= min && ratio(c) < max && (!preferKnown || c.difficulty !== 'expert'));
      if (!pool.length) pool = [...others].sort((a, b) => Math.abs(Math.log(ratio(a)) - Math.log(min)) - Math.abs(Math.log(ratio(b)) - Math.log(min))).slice(0, 5);
      const other = pickRandom(pool);
      const pair = shuffle([item, other]);
      const winner = item.population > other.population ? item : other;
      return {
        hint: 'Einwohner-Duell',
        prompt: text('Wer hat mehr Einwohner?', 'prompt-text duel-question'),
        layout: 'duel',
        options: pair.map((c) => choice(c, el('span', { className: 'duel-option' }, flagImg(c.iso2), el('span', { textContent: c.name })), { reveal: formatPopulation(c.population) })),
        correctId: winner.id,
        compact: true,
        review: { flag: winner.iso2, text: `${pair[0].name} (${formatPopulation(pair[0].population)}) vs. ${pair[1].name} (${formatPopulation(pair[1].population)})` },
      };
    },
  },

  // --- Germany ---

  stateToCapital: {
    data: 'states',
    async build(item, ctx) {
      const wrong = pickWrong(ctx.states.filter((s) => s.id !== item.id), { level: item.difficulty, similarity: (s) => -distance(ctx.stateCenter(s), ctx.stateCenter(item)), answerOf: (s) => s.capital, correct: item });
      return {
        hint: 'Wie heißt die Landeshauptstadt?',
        prompt: text(item.name),
        layout: 'list',
        options: [item, ...wrong].map((s) => choice(s, s.capital)),
        correctId: item.id,
        review: { text: `${item.name}: ${item.capital}` },
      };
    },
  },

  capitalToState: {
    data: 'states',
    async build(item, ctx) {
      const wrong = pickWrong(ctx.states.filter((s) => s.id !== item.id), { level: item.difficulty, similarity: (s) => -distance(ctx.stateCenter(s), ctx.stateCenter(item)), answerOf: (s) => s.name, correct: item });
      return {
        hint: 'Von welchem Bundesland ist das die Hauptstadt?',
        prompt: text(item.capital),
        layout: 'list',
        options: [item, ...wrong].map((s) => choice(s, s.name)),
        correctId: item.id,
        review: { text: `${item.capital} → ${item.name}` },
      };
    },
  },

  germanyMapToState: {
    data: 'states',
    async build(item, ctx) {
      const wrong = pickWrong(ctx.states.filter((s) => s.id !== item.id), { level: item.difficulty, similarity: (s) => -distance(ctx.stateCenter(s), ctx.stateCenter(item)), answerOf: (s) => s.name, correct: item });
      return {
        hint: 'Welches Bundesland ist markiert?',
        prompt: await germanyMap({ state: item.id }),
        layout: 'list',
        options: [item, ...wrong].map((s) => choice(s, s.name)),
        correctId: item.id,
        review: { text: `Auf der Karte: ${item.name}` },
      };
    },
  },

  // Landeshauptstädte and the city states are left out: their answer is in the name
  // or already asked by the Hauptstadt questions.
  cityToState: {
    data: 'cities',
    eligible: (city, ctx) => !ctx.states.some((s) => s.capital === city.name || s.name === city.name),
    async build(city, ctx) {
      const state = ctx.stateById.get(city.state);
      const wrong = pickWrong(ctx.states.filter((s) => s.id !== state.id), { level: city.difficulty, similarity: (s) => -distance(ctx.stateCenter(s), city), answerOf: (s) => s.name, correct: state });
      return {
        hint: 'In welchem Bundesland liegt diese Stadt?',
        prompt: text(city.name),
        layout: 'list',
        options: [state, ...wrong].map((s) => choice(s, s.name)),
        correctId: state.id,
        review: { text: `${city.name} → ${state.name}` },
      };
    },
  },

  germanyMapToCity: {
    data: 'cities',
    async build(city, ctx) {
      // Harder questions offer cities close to the right one.
      const wrong = pickWrong(ctx.cities.filter((c) => c.id !== city.id), { level: city.difficulty, similarity: (c) => -distance(c, city), answerOf: (c) => c.name, correct: city });
      return {
        hint: 'Welche Stadt ist markiert?',
        prompt: await germanyMap({ city }),
        layout: 'list',
        options: [city, ...wrong].map((c) => choice(c, c.name)),
        correctId: city.id,
        review: { text: `Auf der Karte: ${city.name}${ctx.stateById.get(city.state).name === city.name ? '' : ` (${ctx.stateById.get(city.state).name})`}` },
      };
    },
  },
};

// --- Modes -----------------------------------------------------------------------

const WORLD_KINDS = ['flagToCountry', 'countryToFlag', 'countryToCapital', 'capitalToCountry', 'mapToCountry', 'countryToMap', 'neighbor', 'populationDuel'];

export const MODES = [
  { id: 'mix', icon: '🎲', title: 'Zufallsmix', hint: 'Flaggen, Hauptstädte, Karten, Nachbarn … alles gemischt', kinds: WORLD_KINDS, group: 'special', accent: 'violet' },
  { id: 'blitz', icon: '⚡', title: 'Blitzrunde', hint: '60 Sekunden, so viele wie möglich', kinds: ['flagToCountry', 'countryToFlag', 'countryToCapital', 'capitalToCountry', 'mapToCountry'], blitz: true, group: 'special', accent: 'amber' },
  { id: 'flag-to-country', icon: '🏳️', title: 'Flagge → Land', hint: 'Welches Land hat diese Flagge?', kinds: ['flagToCountry'], group: 'world', accent: 'blue' },
  { id: 'country-to-flag', icon: '🎌', title: 'Land → Flagge', hint: 'Welche Flagge gehört zum Land?', kinds: ['countryToFlag'], group: 'world', accent: 'sky' },
  { id: 'country-to-capital', icon: '🏛️', title: 'Hauptstädte', hint: 'Land → Hauptstadt und umgekehrt', kinds: ['countryToCapital', 'capitalToCountry'], group: 'world', accent: 'teal' },
  { id: 'map-to-country', icon: '🗺️', title: 'Karte → Land', hint: 'Welches Land ist markiert?', kinds: ['mapToCountry'], group: 'world', accent: 'green' },
  { id: 'country-to-map', icon: '📍', title: 'Land → Karte', hint: 'Finde das Land auf der Weltkarte', kinds: ['countryToMap'], group: 'world', accent: 'lime' },
  { id: 'neighbors', icon: '🤝', title: 'Nachbarländer', hint: 'Welches Land grenzt an …?', kinds: ['neighbor'], group: 'world', accent: 'orange' },
  { id: 'population', icon: '👥', title: 'Einwohner-Duell', hint: 'Welches Land hat mehr Einwohner?', kinds: ['populationDuel'], group: 'world', accent: 'rose' },
  { id: 'germany', icon: '🇩🇪', title: 'Deutschland', hint: 'Bundesländer, Landeshauptstädte und Städte auf der Karte', kinds: ['stateToCapital', 'capitalToState', 'germanyMapToState', 'cityToState', 'germanyMapToCity'], group: 'germany', accent: 'red' },
];

export const GROUPS = [
  { id: 'special', title: 'Spezial' },
  { id: 'world', title: 'Welt' },
  { id: 'germany', title: 'Deutschland' },
];

// Everything the kinds need to look things up.
export async function loadContext() {
  const [countries, germany] = await Promise.all([load('countries'), load('germany')]);
  const stateById = new Map(germany.states.map((s) => [s.id, s]));
  const capitalCity = new Map(germany.states.map((s) => [s.id, germany.cities.find((c) => c.name === s.capital)]));
  return {
    countries,
    countryById: new Map(countries.map((c) => [c.id, c])),
    states: germany.states,
    stateById,
    cities: germany.cities,
    // A Bundesland's position on the map is that of its capital.
    stateCenter: (s) => capitalCity.get(s.id) ?? { x: 0, y: 0 },
    data: { countries, states: germany.states, cities: germany.cities },
  };
}
