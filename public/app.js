import { play, isMuted, setMuted } from './sound.js';
import { confetti } from './confetti.js';
import { $, el, flagImg, load, pickRandom, storage } from './util.js';
import { pickerMap } from './maps.js';
import { GROUPS, KINDS, MODES, loadContext } from './questions.js';

const LIVES = 3;
const LEVELS = ['easy', 'medium', 'hard', 'expert'];
const LEVEL_LABEL = { easy: 'Leicht', medium: 'Mittel', hard: 'Schwer', expert: 'Sehr schwer' };
const LEVEL_POINTS = { easy: 10, medium: 15, hard: 20, expert: 30 };
const QUESTION_SECONDS = 10;
const SPEED_BONUS = 5; // extra points for an instant answer, less the longer it takes
const STREAK_STEP = 5; // every 5 right answers in a row raise the multiplier by 0.5 ...
const MAX_MULTIPLIER = 3; // ... up to x3
const LIFE_STREAK = 10; // every 10 in a row give a life back (or bonus points with full lives)
const FULL_LIVES_BONUS = 50;
// After how many answers a run moves up to medium, hard and expert questions.
const LEVEL_STEPS = [8, 18, 30];
// Now and then a question from the level below keeps the run varied.
const EASIER_SHARE = 0.25;
const BLITZ_SECONDS = 60;
const BLITZ_PENALTY = 3; // seconds lost per wrong answer
const BLITZ_LEVEL_STEPS = [5, 12, 20];
const REVIEW_MAX = 8;

// --- Game ------------------------------------------------------------------

let ctx = null;
let game = null;

const levelSteps = (g) => (g.mode.blitz ? BLITZ_LEVEL_STEPS : LEVEL_STEPS);
const levelIndex = (g) => levelSteps(g).filter((n) => g.answered >= n).length;
const multiplier = (streak) => Math.min(MAX_MULTIPLIER, 1 + 0.5 * Math.floor(streak / STREAK_STEP));

// One entry per data item; it remembers which of the mode's kinds can ask about it.
function buildPool(mode) {
  const entries = new Map();
  for (const kindId of mode.kinds) {
    const kind = KINDS[kindId];
    for (const item of ctx.data[kind.data]) {
      if (kind.eligible && !kind.eligible(item, ctx)) continue;
      const key = `${kind.data}:${item.id}`;
      if (!entries.has(key)) entries.set(key, { key, item, kinds: [] });
      entries.get(key).kinds.push(kindId);
    }
  }
  return [...entries.values()];
}

// Picks an unused entry at the run's level (sometimes one below), falling back
// to the nearest level that still has questions.
function nextEntry(g) {
  let level = levelIndex(g);
  if (level > 0 && Math.random() < EASIER_SHARE) level -= 1;
  const order = [...LEVELS.slice(level), ...LEVELS.slice(0, level).reverse()];
  for (const difficulty of order) {
    const open = g.pool.filter((e) => e.item.difficulty === difficulty && !g.used.has(e.key));
    if (open.length) return pickRandom(open);
  }
  return null;
}

// In mixed modes the same kind of question shouldn't come twice in a row.
function pickKind(g, entry) {
  const fresh = entry.kinds.filter((k) => k !== g.lastKind);
  return pickRandom(fresh.length ? fresh : entry.kinds);
}

async function startGame(mode) {
  ctx ??= await loadContext();
  game = {
    mode,
    pool: buildPool(mode),
    used: new Set(),
    lives: LIVES,
    score: 0,
    answered: 0,
    correct: 0,
    streak: 0,
    bestStreak: 0,
    missed: [],
    startedAt: Date.now(),
    locked: true,
    best: null,
    record: false,
    level: 0,
  };
  // The current #1 of this mode; beating it during the run plays the record sound.
  const current = game;
  fetchScores().then((scores) => { current.best = scores[mode.id]?.[0]?.score ?? 0; }).catch(() => {});
  $('screen-game').classList.toggle('blitz', Boolean(mode.blitz));
  $('game-title').textContent = `${mode.icon} ${mode.title}`;
  show('game');
  renderStatus();
  renderStreak();
  if (mode.blitz) {
    game.deadline = performance.now() + BLITZ_SECONDS * 1000;
    startBlitzClock();
  }
  await nextQuestion();
}

function renderStatus() {
  const lives = $('lives');
  if (game.mode.blitz) {
    lives.replaceChildren();
  } else {
    lives.replaceChildren(...Array.from({ length: LIVES }, (_, i) => el('span', { className: i < game.lives ? 'heart' : 'heart lost', textContent: i < game.lives ? '❤️' : '🖤' })));
  }
  $('score').textContent = game.score.toLocaleString('de-DE');
}

function renderStreak() {
  const badge = $('streak');
  const m = multiplier(game.streak);
  badge.hidden = game.streak < 2;
  badge.textContent = `🔥 ${game.streak}${m > 1 ? ` · ×${String(m).replace('.', ',')}` : ''}`;
  badge.classList.toggle('hot', m > 1);
}

function renderLevel(item) {
  const level = $('level');
  const index = LEVELS.indexOf(item.difficulty);
  level.dataset.level = item.difficulty;
  level.replaceChildren(
    el('span', { textContent: `Frage ${game.answered + 1}` }),
    el('span', { className: 'level-dots', ariaHidden: 'true' }, ...LEVELS.map((_, i) => el('i', { className: i <= index ? 'on' : '' }))),
    el('span', { textContent: LEVEL_LABEL[item.difficulty] }),
  );
}

function toast(message, kind = '') {
  const node = el('div', { className: `toast ${kind}`, textContent: message });
  $('toasts').appendChild(node);
  setTimeout(() => node.remove(), 1800);
}

function floatText(message, kind = '') {
  const node = el('div', { className: `float-points ${kind}`, textContent: message });
  $('score-wrap').appendChild(node);
  setTimeout(() => node.remove(), 1100);
}

// Restarts a CSS animation on a node.
function animate(node, className) {
  node.classList.remove(className);
  void node.offsetWidth;
  node.classList.add(className);
}

// Waits (briefly) for flags to load so the question doesn't jump around.
function imagesReady(nodes, timeout = 500) {
  const images = nodes.flatMap((n) => (n instanceof Element ? [...(n.tagName === 'IMG' ? [n] : []), ...n.querySelectorAll('img')] : []));
  const loaded = Promise.all(images.map((img) => (img.complete ? null : img.decode?.().catch(() => {}))));
  return Promise.race([loaded, new Promise((r) => setTimeout(r, timeout))]);
}

async function nextQuestion() {
  const current = game;
  const entry = nextEntry(current);
  if (!entry) return endGame(true);
  current.used.add(entry.key);
  const kindId = pickKind(current, entry);
  current.lastKind = kindId;
  const q = await KINDS[kindId].build(entry.item, ctx);
  if (game !== current) return;
  current.q = q;
  current.item = entry.item;

  const level = levelIndex(current);
  if (level > current.level) {
    current.level = level;
    toast(`Stufe ${level + 1}: ${LEVEL_LABEL[LEVELS[level]]}`, 'level');
    play('levelup');
  }
  renderLevel(entry.item);

  const box = $('question');
  const answers = $('answers');
  const prompt = el('div', { className: 'prompt' }, el('div', { className: 'prompt-label', textContent: q.hint }), q.prompt);
  box.classList.toggle('compact', q.layout === 'map' || Boolean(q.compact));

  if (q.layout === 'map') {
    const picker = await pickerMap({ onConfirm: (id) => answer(id, null), canTap: () => game && !game.locked && game.q?.layout === 'map' });
    if (game !== current) return;
    pickMapRef = picker;
    box.replaceChildren(prompt);
    answers.className = 'answers map-mode';
    picker.reset();
    answers.replaceChildren(picker.node);
  } else {
    const buttons = q.options.map((opt, i) => {
      const button = el('button', { type: 'button', className: 'answer' }, opt.content);
      button.dataset.id = opt.id;
      button.style.setProperty('--i', i);
      if (opt.label) button.setAttribute('aria-label', opt.label);
      button.addEventListener('click', () => answer(opt.id, button));
      return button;
    });
    // Shuffle the options so the right one isn't always first.
    buttons.sort(() => Math.random() - 0.5);
    await imagesReady([q.prompt, ...buttons]);
    if (game !== current) return;
    box.replaceChildren(prompt);
    answers.className = `answers ${q.layout}`;
    answers.replaceChildren(...buttons);
  }
  animate(box, 'enter');
  animate(answers, 'enter');
  current.locked = false;
  current.shownAt = performance.now();
  if (!current.mode.blitz) startTimer();
}

// Countdown per question; running out counts as a wrong answer.
function startTimer() {
  const current = game;
  const seconds = current.q.seconds ?? QUESTION_SECONDS;
  const deadline = performance.now() + seconds * 1000;
  current.questionSeconds = seconds;
  const bar = $('timer-bar');
  const text = $('timer-text');
  const timer = $('timer');
  let lastTick = null;
  const tick = () => {
    if (game !== current || current.locked) return;
    const left = Math.max(0, deadline - performance.now());
    bar.style.transform = `scaleX(${left / (seconds * 1000)})`;
    const whole = Math.ceil(left / 1000);
    text.textContent = `${whole} s`;
    timer.classList.toggle('urgent', left <= 3000);
    if (left <= 3000 && left > 0 && whole !== lastTick) play('tick');
    lastTick = whole;
    if (left === 0) answer(current.q.layout === 'map' ? pickMapSelection() : null, null);
    else current.timer = requestAnimationFrame(tick);
  };
  cancelAnimationFrame(current.timer);
  tick();
}

let pickMapRef = null;
function pickMapSelection() {
  return pickMapRef?.selection ?? null;
}

// Blitz: one clock for the whole run.
function startBlitzClock() {
  const current = game;
  const bar = $('timer-bar');
  const text = $('timer-text');
  const timer = $('timer');
  let lastTick = null;
  const tick = () => {
    if (game !== current || current.over) return;
    const left = Math.max(0, current.deadline - performance.now());
    bar.style.transform = `scaleX(${Math.min(1, left / (BLITZ_SECONDS * 1000))})`;
    const whole = Math.ceil(left / 1000);
    text.textContent = `${whole} s`;
    timer.classList.toggle('urgent', left <= 10000);
    if (left <= 5000 && left > 0 && whole !== lastTick) play('tick');
    lastTick = whole;
    if (left === 0) {
      current.locked = true;
      endGame(false, 'Zeit abgelaufen');
    } else {
      requestAnimationFrame(tick);
    }
  };
  tick();
}

function answer(choiceId, button) {
  const g = game;
  if (!g || g.locked) return;
  g.locked = true;
  cancelAnimationFrame(g.timer);
  const q = g.q;
  const correct = choiceId != null && choiceId === q.correctId;
  g.answered += 1;

  if (q.layout === 'map') {
    pickMapRef.reveal(q.correctId, choiceId);
  } else {
    for (const b of $('answers').children) {
      b.disabled = true;
      const opt = q.options.find((o) => o.id === b.dataset.id);
      if (b.dataset.id === q.correctId) b.classList.add('correct');
      if (opt?.reveal) b.append(el('small', { className: 'reveal', textContent: opt.reveal }));
    }
  }

  if (correct) {
    g.correct += 1;
    g.streak += 1;
    g.bestStreak = Math.max(g.bestStreak, g.streak);
    const elapsed = (performance.now() - g.shownAt) / 1000;
    const speed = g.mode.blitz ? 0 : Math.round(SPEED_BONUS * Math.max(0, 1 - elapsed / g.questionSeconds));
    const m = multiplier(g.streak);
    const points = Math.round((LEVEL_POINTS[g.item.difficulty] + speed) * m);
    g.score += points;
    floatText(`+${points}${m > 1 ? ` ×${String(m).replace('.', ',')}` : ''}`);
    animate($('score-wrap'), 'bump');
    navigator.vibrate?.(15);

    let sound = g.streak % STREAK_STEP === 0 ? 'streak' : 'correct';
    if (g.streak % STREAK_STEP === 0) toast(`🔥 ${g.streak} richtig in Folge!`, 'streak');
    if (!g.mode.blitz && g.streak % LIFE_STREAK === 0) {
      if (g.lives < LIVES) {
        g.lives += 1;
        toast('❤️ Extra-Leben!', 'life');
      } else {
        g.score += FULL_LIVES_BONUS;
        toast(`⭐ +${FULL_LIVES_BONUS} Bonus`, 'life');
      }
      sound = 'life';
    }
    // With no previous entries every score would be a "record", so a first
    // run only gets the fanfare at game over.
    if (!g.record && g.best > 0 && g.score > g.best) {
      g.record = true;
      sound = 'record';
      toast('🏆 Neuer Rekord!', 'record');
      confetti({ count: 80 });
    }
    play(sound);
    button?.classList.add('pop');
  } else {
    g.streak = 0;
    button?.classList.add('wrong');
    if (choiceId == null && !g.mode.blitz) $('timer-text').textContent = 'Zeit!';
    if (g.mode.blitz) {
      g.deadline -= BLITZ_PENALTY * 1000;
      floatText(`−${BLITZ_PENALTY} s`, 'minus');
    } else {
      g.lives -= 1;
    }
    g.missed.push(q.review);
    play('wrong');
    navigator.vibrate?.(150);
    animate($('screen-game'), 'shake');
  }
  renderStatus();
  renderStreak();
  if (!correct && !g.mode.blitz) animate($('lives'), 'hurt');

  const delay = g.mode.blitz ? (correct ? 450 : 1000) : correct ? 900 : q.layout === 'map' ? 2200 : 1700; // the map needs a moment to fly to the answer
  setTimeout(() => {
    if (game !== g || g.over) return;
    if (g.lives <= 0) endGame(false);
    else nextQuestion();
  }, delay);
}

// --- Game over & highscores --------------------------------------------------

async function fetchScores() {
  const res = await fetch('api/highscores');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function renderScoreList(list, node, highlight) {
  if (!list?.length) {
    node.replaceChildren(el('li', { className: 'empty', textContent: 'Noch keine Einträge. Sei die oder der Erste!' }));
    return;
  }
  const fmt = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium' });
  const medals = ['🥇', '🥈', '🥉'];
  node.replaceChildren(
    ...list.map((e, i) => {
      const details = [fmt.format(new Date(e.date)), e.correct != null ? `${e.correct}/${e.answered} richtig` : `${e.answered} Fragen`];
      if (e.bestStreak) details.push(`🔥 ${e.bestStreak}`);
      details.push(formatDuration(e.durationSec));
      const li = el(
        'li',
        {},
        el('span', { className: 'rank', textContent: medals[i] ?? `${i + 1}.` }),
        el('span', { className: 'who' }, e.name, el('small', { textContent: details.join(' · ') })),
        el('span', { className: 'pts', textContent: e.score.toLocaleString('de-DE') }),
      );
      if (highlight && e.date === highlight.date && e.name === highlight.name) li.classList.add('me');
      return li;
    }),
  );
}

function formatDuration(sec) {
  const m = Math.floor(sec / 60);
  return m ? `${m} min ${sec % 60} s` : `${sec} s`;
}

function renderReview(missed) {
  const box = $('review');
  box.hidden = !missed.length;
  if (!missed.length) return;
  const items = missed.slice(-REVIEW_MAX).map((r) => el('li', {}, r.flag ? flagImg(r.flag) : el('span', { className: 'review-dot', textContent: '📌' }), el('span', { textContent: r.text })));
  box.querySelector('ul').replaceChildren(...items);
}

function stat(value, label) {
  return el('div', { className: 'stat' }, el('strong', { textContent: value }), el('span', { textContent: label }));
}

async function endGame(completed, reason) {
  const finished = game;
  if (finished.over) return;
  finished.over = true;
  finished.locked = true;
  cancelAnimationFrame(finished.timer);
  const duration = Math.round((Date.now() - finished.startedAt) / 1000);
  $('over-title').textContent = completed ? 'Alles geschafft! 🎉' : reason ?? 'Spiel vorbei';
  $('final-score').textContent = finished.score.toLocaleString('de-DE');
  $('over-mode').textContent = `${finished.mode.icon} ${finished.mode.title}`;
  const accuracy = finished.answered ? Math.round((finished.correct / finished.answered) * 100) : 0;
  $('over-stats').replaceChildren(
    stat(`${finished.correct}/${finished.answered}`, 'richtig'),
    stat(`${accuracy} %`, 'Trefferquote'),
    stat(`🔥 ${finished.bestStreak}`, 'beste Serie'),
    stat(formatDuration(duration), 'Dauer'),
  );
  renderReview(finished.missed);
  const form = $('save-form');
  form.hidden = true;
  $('over-list').replaceChildren();
  show('over');
  if (completed) confetti();

  let list = [];
  try {
    list = (await fetchScores())[finished.mode.id] ?? [];
  } catch {
    $('over-list').replaceChildren(el('li', { className: 'empty', textContent: 'Bestenliste nicht erreichbar.' }));
    if (!finished.record) play('gameover');
    return;
  }
  renderScoreList(list, $('over-list'));
  const isRecord = finished.score > 0 && finished.score > (list[0]?.score ?? 0);
  if (isRecord) {
    $('over-title').textContent = 'Neuer Rekord! 🏆';
    if (!finished.record) play('record');
    finished.record = true;
    confetti();
  } else if (!completed) {
    play('gameover');
  }
  const qualifies = finished.score > 0 && (list.length < 10 || finished.score > list[list.length - 1].score);
  if (!qualifies) return;
  if (!isRecord) confetti({ count: 70 });

  form.hidden = false;
  const input = $('player-name');
  input.value = storage.get('playerName') ?? '';
  form.onsubmit = async (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    storage.set('playerName', name);
    form.querySelector('button').disabled = true;
    try {
      const res = await fetch('api/highscores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: finished.mode.id,
          name,
          score: finished.score,
          answered: finished.answered,
          correct: finished.correct,
          bestStreak: finished.bestStreak,
          durationSec: duration,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { list: updated, rank } = await res.json();
      form.hidden = true;
      renderScoreList(updated, $('over-list'), rank ? updated[rank - 1] : null);
    } catch {
      alert('Speichern fehlgeschlagen. Bitte nochmal versuchen.');
    } finally {
      form.querySelector('button').disabled = false;
    }
  };
}

async function showHighscores(modeId = storage.get('scoreTab') ?? MODES[0].id) {
  if (!MODES.some((m) => m.id === modeId)) modeId = MODES[0].id;
  show('highscores');
  const tabs = $('score-tabs');
  tabs.replaceChildren(
    ...MODES.map((m) => {
      const b = el('button', { type: 'button', textContent: `${m.icon} ${m.title}` });
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', m.id === modeId);
      b.addEventListener('click', () => {
        storage.set('scoreTab', m.id);
        showHighscores(m.id);
      });
      return b;
    }),
  );
  tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  try {
    renderScoreList((await fetchScores())[modeId], $('score-list'));
  } catch {
    $('score-list').replaceChildren(el('li', { className: 'empty', textContent: 'Bestenliste nicht erreichbar.' }));
  }
}

// --- Navigation --------------------------------------------------------------

function show(name) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== `screen-${name}`;
  window.scrollTo(0, 0);
  if (name === 'home') renderBestScores();
}

async function renderFlagCredits() {
  const list = document.querySelector('#flag-credits ul');
  if (list.childElementCount) return;
  try {
    const [credits, countries] = await Promise.all([load('flags'), load('countries')]);
    for (const c of countries) {
      const credit = credits[c.iso2];
      if (!credit) continue;
      const link = el('a', { href: credit.page, target: '_blank', rel: 'noopener' });
      link.textContent = credit.file;
      const li = el('li');
      li.append(`${c.name}: `, link, `, ${credit.license}${credit.artist ? `, ${credit.artist}` : ''}`);
      list.append(li);
    }
  } catch {
    document.getElementById('flag-credits').hidden = true;
  }
}

function navigate(target) {
  if (target === 'highscores') return showHighscores();
  if (target === 'about') {
    load('meta').then((meta) => {
      const date = new Date(meta.generatedAt).toLocaleDateString('de-DE');
      const how = meta.difficultyMethod === 'pageviews' ? 'Wikipedia-Seitenaufrufe und Einwohnerzahl' : 'Einwohnerzahl';
      $('data-meta').textContent = `Datenstand: ${date}. Schwierigkeitsgrad berechnet aus: ${how}.`;
    }).catch(() => {});
    renderFlagCredits();
  }
  show(target);
}

function renderSoundToggles() {
  for (const b of document.querySelectorAll('.sound-toggle')) {
    b.textContent = isMuted() ? '🔇' : '🔊';
    b.setAttribute('aria-label', isMuted() ? 'Ton einschalten' : 'Ton ausschalten');
    b.setAttribute('aria-pressed', String(isMuted()));
  }
}

// Shows the current #1 score on each mode card.
async function renderBestScores() {
  try {
    const scores = await fetchScores();
    for (const badge of document.querySelectorAll('.mode-best')) {
      const best = scores[badge.dataset.mode]?.[0];
      badge.textContent = best ? `🏆 ${best.score.toLocaleString('de-DE')}` : '';
      badge.title = best ? `Rekord von ${best.name}` : '';
    }
  } catch { /* offline: no badges */ }
}

function renderModes() {
  const groups = GROUPS.map((group) => {
    const modes = MODES.filter((m) => m.group === group.id);
    return el(
      'section',
      { className: `mode-group mode-group-${group.id}` },
      el('h2', { textContent: group.title }),
      el(
        'ul',
        { className: 'mode-list' },
        ...modes.map((mode) => {
          const button = el(
            'button',
            { type: 'button', className: `mode-card accent-${mode.accent}` },
            el('span', { className: 'mode-icon', textContent: mode.icon }),
            el('span', { className: 'mode-text' }, el('strong', { textContent: mode.title }), el('small', { textContent: mode.hint })),
            el('span', { className: 'mode-best' }),
          );
          button.querySelector('.mode-best').dataset.mode = mode.id;
          button.addEventListener('click', () => startGame(mode));
          return el('li', {}, button);
        }),
      ),
    );
  });
  $('modes').replaceChildren(...groups);
}

function init() {
  renderSoundToggles();
  for (const b of document.querySelectorAll('.sound-toggle')) {
    b.addEventListener('click', () => {
      setMuted(!isMuted());
      renderSoundToggles();
      play('correct'); // short preview when switching on
    });
  }
  renderModes();
  renderBestScores();
  document.addEventListener('click', (event) => {
    const nav = event.target.closest('[data-nav]');
    if (nav) navigate(nav.dataset.nav);
  });
  $('quit').addEventListener('click', () => {
    if (game && !game.over && game.answered > 0 && !confirm('Spiel wirklich beenden?')) return;
    if (game) game.over = true;
    game = null;
    show('home');
  });
  $('again').addEventListener('click', () => startGame(game.mode));
  // Warm up the data so the first question appears instantly.
  loadContext().then((c) => { ctx ??= c; }).catch(() => {});
}

init();
