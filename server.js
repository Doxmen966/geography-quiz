import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import compression from 'compression';

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.resolve('storage');
const SCORES_FILE = path.join(DATA_DIR, 'highscores.json');
const MODES = ['mix', 'blitz', 'flag-to-country', 'country-to-flag', 'country-to-capital', 'map-to-country', 'country-to-map', 'neighbors', 'population', 'germany'];
const TOP = 10;
// Version 2 counts points (level, speed, streaks) instead of right answers.
const SCORES_VERSION = 2;

async function loadScores() {
  try {
    const { version, modes } = JSON.parse(await fs.readFile(SCORES_FILE, 'utf8'));
    return version === SCORES_VERSION ? modes : {};
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

// Scores from version 1 (right answers only) can't be compared with points, so they are
// moved aside to highscores-v1.json once and the lists start fresh.
async function migrateScores() {
  let old;
  try {
    old = JSON.parse(await fs.readFile(SCORES_FILE, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (old.version === SCORES_VERSION) return;
  const backup = path.join(DATA_DIR, 'highscores-v1.json');
  await fs.rename(SCORES_FILE, backup);
  console.log(`Old highscores moved to ${backup}`);
}

// Writes go through a queue so two finished games can't overwrite each other.
let writeQueue = Promise.resolve();
function saveScore(entry) {
  const run = writeQueue.then(async () => {
    const scores = await loadScores();
    const list = [...(scores[entry.mode] ?? []), entry].sort((a, b) => b.score - a.score || a.date.localeCompare(b.date)).slice(0, TOP);
    scores[entry.mode] = list;
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmp = `${SCORES_FILE}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ version: SCORES_VERSION, modes: scores }, null, 1));
    await fs.rename(tmp, SCORES_FILE);
    return list;
  });
  writeQueue = run.catch(() => {});
  return run;
}

const app = express();
app.use(compression());
app.use(express.json({ limit: '4kb' }));

app.get('/api/highscores', async (req, res, next) => {
  try {
    res.json(await loadScores());
  } catch (err) {
    next(err);
  }
});

app.post('/api/highscores', async (req, res, next) => {
  const { mode, name, score, answered, correct, bestStreak, durationSec } = req.body ?? {};
  const isCount = (n, max = 100000) => Number.isInteger(n) && n >= 0 && n < max;
  const valid =
    MODES.includes(mode) && typeof name === 'string' && name.trim() &&
    isCount(score, 10_000_000) && isCount(answered) && isCount(correct) && correct <= answered && isCount(bestStreak) && bestStreak <= correct && isCount(durationSec);
  if (!valid) return res.status(400).json({ error: 'invalid highscore' });
  try {
    const entry = { mode, name: name.trim().slice(0, 20), score, answered, correct, bestStreak, durationSec, date: new Date().toISOString() };
    const list = await saveScore(entry);
    res.json({ list, rank: list.indexOf(entry) + 1 || null });
  } catch (err) {
    next(err);
  }
});

app.use(express.static('public', { maxAge: '1h' }));

await migrateScores();
app.listen(PORT, () => console.log(`Geography quiz listening on http://localhost:${PORT} (highscores in ${DATA_DIR})`));
