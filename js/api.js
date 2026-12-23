import { localGuess, recordedResult, spotOf } from './recorded.js';

// Address of the judge server, e.g. 'https://example.com'. Empty = recorded/local mode.
export const SERVER_BASE = 'https://townon-judge.civiclogy.workers.dev';
const TIMEOUT_MS = 4000;

const GAP_MS = 180;           // while someone types, at most one question in this time
const CALM_MS = 400;          // typing has stopped this long: now an unclear answer counts too
const SLOW_MS = 1500;
const SLOW_LIMIT = 4;         // this many slow answers end live asking for the sentence
const MAX_OPEN = 3;           // questions on their way at the same time
const MAX_LIVE_CALLS = 40;    // per sentence

const STATUSES = ['match', 'unsure', 'not_demand'];

// The server gives a day pass to a browser that Cloudflare Turnstile takes for a real visitor's; its limits count per pass.
// Without a pass (check blocked or not ready yet) the server still answers, from a small share for all of them together.
export const CHECK_KEY = '0x4AAAAAAG9XNGbe3ITXiI1V';                     // public key of the Turnstile widget; empty = no check
const KEPT = 'townon-pass';
let pass = '';
const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

export function getPass(box) {
  if (!SERVER_BASE || !CHECK_KEY) return;
  try { const kept = localStorage.getItem(KEPT) || ''; if (kept.split('.')[1] === today()) { pass = kept; return; } } catch { /* no storage: a new pass each visit */ }
  const script = document.createElement('script');
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  script.async = true;
  script.onload = () => window.turnstile.ready(() => window.turnstile.render(box, {
    sitekey: CHECK_KEY, theme: 'light', appearance: 'interaction-only',   // seen only by someone who has to tick it
    'error-callback': () => true,
    callback: async (token) => {
      try {
        const res = await fetch(SERVER_BASE.replace(/\/$/, '') + '/pass', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ token }) });
        if (!res.ok) return;
        pass = (await res.json()).pass;
        localStorage.setItem(KEPT, pass);
      } catch { /* goes on without a pass */ }
    },
  }));
  document.head.append(script);
}

async function ask(text, content, final, signal) {
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  const timer = setTimeout(stop, TIMEOUT_MS);
  signal.addEventListener('abort', stop);
  try {
    const res = await fetch(SERVER_BASE.replace(/\/$/, '') + '/judge', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },   // JSON would make the browser ask for permission first, one more round trip
      body: JSON.stringify({ text, final, pass }),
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
  let timer = 0, calmTimer = 0, calls = 0, slow = 0, off = false, calm = false, asked = 0, shown = 0, last = 0;
  let current = '', matched = '';                // matched: text of the last clear match
  let now = {};                                  // topic and place that stand in the town
  const answers = new Map();                     // text -> result, for this sentence
  const open = new Map();                        // text -> its question on the way

  const cancel = () => {
    clearTimeout(timer); clearTimeout(calmTimer); timer = 0;
    open.forEach((ctl) => ctl.abort()); open.clear();
  };

  const live = {
    offline: !SERVER_BASE,                       // true also after the server failed
    // A new sentence: counters start again.
    restart() {
      cancel();
      calls = slow = last = 0; off = calm = false; current = matched = ''; now = {}; answers.clear();
    },
    update(text) {
      current = text;
      calm = false;
      clearTimeout(calmTimer);
      open.forEach((ctl, t) => { if (!text.startsWith(t)) { ctl.abort(); open.delete(t); } });
      const known = answers.get(text) || recordedResult(text, content);   // our own examples need no server
      if (known) { answers.set(text, known); settle(text, known, ++asked); }
      else if (worthAsking(text, content) && !timer) timer = setTimeout(send, Math.max(30, last + GAP_MS - performance.now()));
      calmTimer = setTimeout(rest, CALM_MS);
    },
    cancel,
    resultFor: (text) => answers.get(text) || null,
    remember(text, result) { answers.set(text, result); },
  };

  // Typing has stopped: the answer to exactly these words counts, whatever it says.
  function rest() {
    calm = true;
    const text = withoutTrailingJamo(current), known = answers.get(text);
    if (known) settle(text, known, asked);
    else if (worthAsking(current, content) && !open.has(text)) send();
  }

  // While words are still coming, a building or place that stands is not taken back for a less clear answer: half a sentence often says less.
  function settle(text, result, nr) {
    if (nr < shown) return;                      // a newer question was answered already
    const final = calm && text === withoutTrailingJamo(current);
    const topic = result.status === 'not_demand' ? null : result.topic, place = result.status === 'not_demand' ? null : result.place;
    if (!final && (!spotOf(topic, place) || (now.topic && !topic) || (now.topic === topic && now.place && !place))) return;
    shown = nr;
    now = { topic, place };
    const spot = spotOf(topic, place);
    matched = spot ? text : '';
    onAnswer(spot, spot ? 'match' : 'unsure');
  }

  async function send() {
    clearTimeout(timer); timer = 0;
    const text = withoutTrailingJamo(current);
    if (open.has(text)) return;
    const known = answers.get(text);
    if (known) { settle(text, known, asked); return; }
    if (!SERVER_BASE || off || calls >= MAX_LIVE_CALLS) {
      const holds = matched && current.startsWith(matched);
      if (!holds) { matched = ''; now = {}; }
      onAnswer(holds ? undefined : null, 'closed');
      return;
    }
    if (open.size >= MAX_OPEN) { timer = setTimeout(send, GAP_MS); return; }
    const mine = new AbortController(), nr = ++asked;
    open.set(text, mine);
    last = performance.now();
    calls++;
    const slowTimer = setTimeout(() => { if (++slow >= SLOW_LIMIT) off = true; }, SLOW_MS);
    try {
      const result = await ask(text, content, false, mine.signal);
      live.offline = false;
      answers.set(text, result);
      if (current.startsWith(text)) settle(text, result, nr);
    } catch (e) {
      // 429: the server is up but refuses typing asks when busy; the confirm ask still works.
      if (!mine.signal.aborted) { off = true; live.offline = e.status !== 429; }
    } finally {
      clearTimeout(slowTimer);
      if (open.get(text) === mine) open.delete(text);
    }
  }
  return live;
}

const withoutTrailingJamo = (text) => text.replace(/[ㄱ-ㅣ]+$/, '').trim();

function worthAsking(text, content) {
  const body = withoutTrailingJamo(text);
  if (content.starters.some((s) => s.text.startsWith(body))) return false;
  const starter = content.starters.find((s) => body.startsWith(s.text));
  return (starter ? body.slice(starter.text.length) : body).trim().length >= 2;
}
