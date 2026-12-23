import { localGuess, recordedResult, spotOf } from './recorded.js';

// Address of the judge server, e.g. 'https://example.com'. Empty = recorded/local mode.
export const SERVER_BASE = 'https://townon-judge.civiclogy.workers.dev';
const TIMEOUT_MS = 4000;

const PAUSE_MS = 400;         // ask after typing has stopped this long
const SLOW_MS = 1500;
const SLOW_LIMIT = 2;         // this many slow answers end live asking for the sentence
const MAX_LIVE_CALLS = 8;     // per sentence

const STATUSES = ['match', 'unsure', 'not_demand'];

async function ask(text, content, final, signal) {
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  const timer = setTimeout(stop, TIMEOUT_MS);
  signal.addEventListener('abort', stop);
  try {
    const res = await fetch(SERVER_BASE.replace(/\/$/, '') + '/judge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, final }),
      signal: ctl.signal,
    });
    if (!res.ok) throw Object.assign(new Error('judge ' + res.status), { status: res.status });
    return check(await res.json(), text, content);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

function check(r, text, content) {
  if (!r) throw new Error('bad judge response');
  let status = STATUSES.includes(r.status) ? r.status : 'unsure';   // a status this page does not know: the visitor picks
  // Someone who went on with one of our starters did answer us ("주말에 시간이 비면 영화 보러 가고 싶어요"): never send them back.
  if (status === 'not_demand' && content.starters.some((x) => text.startsWith(x.text))) status = 'unsure';
  if (status === 'match' && !content.topics.has(r.topic)) throw new Error('unknown topic');
  const candidates = (Array.isArray(r.candidates) ? r.candidates : [])
    .filter((id, i, all) => content.topics.has(id) && all.indexOf(id) === i).slice(0, 3);
  return { status, topic: status === 'match' ? r.topic : null, place: content.places.has(r.place) ? r.place : null, candidates };
}

// The answer after the visitor confirms. Always resolves; rejects only when `signal` is aborted.
export async function judge(text, content, signal) {
  const example = recordedResult(text, content);
  if (example) return { ...example, failed: false };
  let failed = false;
  if (SERVER_BASE) {
    try {
      return await ask(text, content, true, signal);
    } catch (e) {
      if (signal.aborted) throw e;
      failed = true;
    }
  }
  return { ...localGuess(text, content), failed };
}

// Answers while the visitor types: onAnswer(spot, 'match') with a spot of spotOf(), onAnswer(null, 'unsure') for a sentence that shows nothing,
// onAnswer(null | undefined, 'closed') when no more can be asked before the visitor confirms (undefined: the last spot still holds).
export function createLive(content, onAnswer) {
  if (SERVER_BASE) fetch(SERVER_BASE.replace(/\/$/, '') + '/health').catch(() => {});   // wakes a sleeping server before the first sentence
  let timer = 0, calls = 0, slow = 0, off = false, pending = null;
  let current = '', asked = '', matched = '';    // matched: text of the last clear match
  const answers = new Map();                     // text -> result, for this sentence

  const cancel = () => {
    clearTimeout(timer);
    if (pending) { pending.abort(); pending = null; asked = ''; }
  };

  const live = {
    offline: !SERVER_BASE,                       // true also after the server failed
    // A new sentence: counters start again.
    restart() {
      cancel();
      calls = slow = 0; off = false; current = asked = matched = ''; answers.clear();
    },
    update(text) {
      clearTimeout(timer);
      current = text;
      if (pending && !text.startsWith(asked)) cancel();
      const known = answers.get(text) || recordedResult(text, content);   // our own examples need no server
      if (known) { cancel(); settle(text, known); return; }
      if (worthAsking(text, content)) timer = setTimeout(send, PAUSE_MS);
    },
    cancel,
    resultFor: (text) => answers.get(text) || null,
    remember(text, result) { answers.set(text, result); },
  };

  function settle(text, result) {
    answers.set(text, result);
    const spot = result.status === 'not_demand' ? null : spotOf(result.topic, result.place);
    matched = spot ? text : '';
    onAnswer(spot, spot ? 'match' : 'unsure');
  }

  async function send() {
    const text = withoutTrailingJamo(current);
    if (pending && text === asked) return;
    const known = answers.get(text);
    if (known) { settle(text, known); return; }
    if (!SERVER_BASE || off || calls >= MAX_LIVE_CALLS) {
      const holds = matched && current.startsWith(matched);
      if (!holds) matched = '';
      onAnswer(holds ? undefined : null, 'closed');
      return;
    }
    if (pending) pending.abort();
    const mine = pending = new AbortController();
    asked = text;
    calls++;
    const slowTimer = setTimeout(() => { if (++slow >= SLOW_LIMIT) off = true; }, SLOW_MS);
    try {
      const result = await ask(text, content, false, mine.signal);
      live.offline = false;
      // Only the newest question counts, and only while the text still continues it.
      if (pending === mine && current.startsWith(text)) settle(text, result);
    } catch (e) {
      // 429: the server is up but refuses typing asks when busy; the confirm ask still works.
      if (!mine.signal.aborted) { off = true; live.offline = e.status !== 429; }
    } finally {
      clearTimeout(slowTimer);
      if (pending === mine) pending = null;
    }
  }
  return live;
}

const withoutTrailingJamo = (text) => text.replace(/[ㄱ-ㅣ]+$/, '').trim();

function worthAsking(text, content) {
  if (/(^|[^ㄱ-ㅣ])[ㄱ-ㅣ]$/.test(text)) return false;    // one loose jamo: a syllable is half typed
  const body = withoutTrailingJamo(text);
  if (content.starters.some((s) => s.text.startsWith(body))) return false;
  const starter = content.starters.find((s) => body.startsWith(s.text));
  return (starter ? body.slice(starter.text.length) : body).trim().length >= 2;
}
