import { createLive, judge, getPass } from './api.js';
import { createMotion } from './motion.js';
import { loadContent, recordedResult, spotOf } from './recorded.js';

const MAX_CHARS = 100;
const TOWN_WAIT_MS = 2500;  // the flow moves on even if the town is still loading or moving
const TAP_LOCK_MS = 350;    // the second tap of a double tap must not hit the next screen's button
const POINT_MS = 200;       // pole and bubble come while the town is still finishing its turn
const OWN_MS = 500;
const REPLY_MS = 750;       // time to see the answer land in the AI's words before the card comes
const SOFT_CHARS = 12;      // letters after which about two thirds of the full blur are reached
const DOUBLE_TAP_PX = 40;
// Start screen: the tile each starter's pole stands on, and the row of its sign: 0 above the town, 1 and 2 below it.
// x, y: the same places as shares of the stage, for when there is no town.
const PLACES = [
  { tile: 'park', row: 1, x: .5, y: .72 },
  { tile: 'sea', row: 0, x: .16, y: .55 },
  { tile: 'crossroads', row: 2, x: .68, y: .62 },
];

const $ = (id) => document.getElementById(id);
const app = $('app'), panel = $('panel'), stage = $('stage'), townBox = $('town');
const field = $('text'), hint = $('hint'), starts = $('starts'), notice = $('notice'), flatBubble = $('flat-bubble');
const pole = $('pole'), bubble = $('bubble'), tells = $('question'), worry = $('worry'), homeTitle = $('home-title');
const views = [...document.querySelectorAll('[data-view]')];
const assetBase = new URL('../../../assets/', import.meta.url).href;
const contentBase = new URL('../content/', import.meta.url).href;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const motion = createMotion(app);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let content, live;

// One visit from sentence to card. `id` also marks which history entries belong to it.
let run = { id: 0 };
let step = 'home';
let lockUntil = 0;
let homeNotice = '';
let liveSpot = null;   // what the town shows for the sentence being typed, see spotOf()
let unclear = false;   // the judge has read that sentence and found nothing to show
let begun = null;      // the starter tapped last

/* ---------- screens ---------- */

// Wording follows content/ui_text.json.
const T = {
  choose: '가장 가까운 것을 골라 주세요',
  chooseFailed: '연결이 안 돼요. 직접 골라 주세요',
  waiting: '이야기를 살펴보고 있어요',
  notDemand: '동네에 바라는 점을 다시 써 주세요',
  empty: '이어서 써 주세요',
  nothing: '이야기를 먼저 써 주세요',
  full: '100자까지 쓸 수 있어요',
  starters: '하나를 골라 이어 써 보세요',
  keepWriting: '떠오르는 대로 이어 써 보세요',
  endings: '예시에서 골라도 돼요',
  other: '이 중에는 없어요',
};

function button(label, onTap) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn';
  b.textContent = label;
  b.addEventListener('click', onTap);
  return b;
}

const draw = {
  home() {
    notice.textContent = homeNotice || quietNotice();
    homeNotice = '';
  },
  wait() {
    $('wait-title').textContent = run.spot ? `${nameOf(run.spot)} 이야기군요` : T.waiting;
  },
  choose() {
    $('choose-title').textContent = run.failed ? T.chooseFailed : T.choose;
    $('candidates').replaceChildren(...run.candidates.map((id) =>
      button(content.topics.get(id).name, (e) => pick('choose', e.currentTarget, (g) => { showTopic(id, true); motion.feed(g, $('wait-title')); }))),
    button(T.other, (e) => pick('choose', e.currentTarget, () => ownCard())));
    clearPick('choose');
  },
  question() {
    const topic = topicOf(run);
    run.answer = null;
    panel.classList.remove('answered');
    $('answers').replaceChildren(...topic.answers.map((a) => button(a.text, (e) => pick('question', e.currentTarget, (g) => answer(a, g)))));
    clearPick('question');
    worry.textContent = topic.neighbor;
  },
  card() {
    const own = !run.answer, [topic, place] = (run.spot || '').split('@');
    $('card-want').textContent = own && topic && place ? `${nameOf('@' + place)} → ${nameOf(topic)}` : run.spot ? nameOf(run.spot) : '';
    $('honest').hidden = !own;
    $('card').classList.toggle('own', own);
    $('card').classList.toggle('long', own && run.text.length > 45);
    if (own) { $('card-line').textContent = run.text; return; }
    // The wish and its condition each begin on a line of their own.
    $('card-line').replaceChildren(...run.answer.card.split(/(?<=\.) (?=단,)/).flatMap((part, i) => {
      const s = document.createElement('span');
      s.textContent = part;
      return i ? [' ', s] : [s];
    }));
  },
};

// The chosen answer flies into the AI's words, which take it in without a reply (nothing here can judge or answer it); then the card comes.
function answer(chosen, g) {
  if (run.answer) return;
  const mine = run;
  run.answer = chosen;
  panel.classList.add('answered');
  motion.feed(g, tells, () => motion.bounce(tells, 'translateY(-6px) scale(1.04, .9)'));
  setTimeout(() => {
    if (run !== mine || step !== 'question' || run.answer !== chosen) return;   // gone back meanwhile
    signs.putAway();
    go('card');
  }, REPLY_MS);
}

/* The chat field stays on screen where nothing has to be written: a numbered board is typed into it, another one can still be picked, and only the send button sends. */

const picks = {};      // step -> what sending does; empty until a board was tapped
const barOf = (name) => panel.querySelector(`[data-pick=${name}]`);
const listOf = (name) => $(name === 'choose' ? 'candidates' : 'answers');

function setPick(name, text) {
  const typed = barOf(name).firstElementChild;
  typed.textContent = text;
}

function clearPick(name) {
  picks[name] = null;
  setPick(name, '');
  barOf(name).lastElementChild.classList.remove('ready');
}

function pick(name, board, send) {
  if (board.classList.contains('picked') || (name === 'question' && run.answer)) return;
  const bar = barOf(name), typed = bar.firstElementChild, before = typed.textContent;
  picks[name] = send;
  listOf(name).querySelectorAll('.btn').forEach((b) => b.classList.toggle('picked', b === board));
  setPick(name, board.textContent);
  bar.lastElementChild.classList.add('ready');
  motion.slip(board, bar, () => motion.bounce(bar, 'scale(1.02, .95)'));
  motion.type(typed, before, board.textContent, () => motion.bounce(bar.lastElementChild.firstElementChild, 'scale(1.3)'));
}

function sendPick(name) {
  const send = picks[name], boards = [...listOf(name).querySelectorAll('.btn')];
  if (!send) { boards.forEach((b) => motion.bounce(b, 'scale(1.05, .95)')); return; }
  motion.typed(barOf(name).firstElementChild);
  const g = motion.ghost(barOf(name).firstElementChild);
  motion.fall(boards);
  clearPick(name);
  send(g);
}
for (const name of ['choose', 'question']) barOf(name).addEventListener('click', (e) => { if (e.target.closest('.send') || !picks[name]) sendPick(name); });

// The neighbour's opinion and its three answers are written in advance. They fit our own examples; to a visitor's own words
// they would be a poor reply, so the page says that no AI talks here yet and keeps the words as they are.
const talks = (text) => !!recordedResult(text, content);
const topicOf = (r) => content.topics.get(r.topic);
function nameOf(spot) {
  const [topic, place] = spot.split('@');
  return (topic ? content.topics.get(topic) : content.places.get(place)).name;
}

function show(next, focus = true) {
  step = next;
  app.dataset.step = next;
  lockUntil = performance.now() + TAP_LOCK_MS;
  document.querySelectorAll('[data-said]').forEach((el) => { el.textContent = run.text || ''; });
  const text = cleanText(field.value), said = !!homeNotice;
  if (next === 'home') {
    // Back at a sentence: the town goes on with what was understood last.
    if (!text) liveSpot = null; else if (text === run.text) liveSpot = run.spot || null;
    if (liveSpot) unclear = false;
    if (!liveSpot) signs.point(null);   // before the start signs are laid out
  }
  draw[next]();
  views.forEach((v) => { v.hidden = v.dataset.view !== next; });
  syncStarts();
  panel.scrollTop = 0;
  if (focus) (next === 'home' ? homeTitle : views.find((v) => !v.hidden).querySelector('.title')).focus({ preventScroll: true });
  if (next === 'home') soften(field.value); else if (next === 'question') town.typed(1);
  if (next === 'card') { if (run.spot) town.play('bloom'); else town.typed(0); }   // no place: the whole town comes into focus
  let shown = null;                               // waiting without a topic: the town stays as it is until the answer
  if (next === 'home') {
    $('heard').textContent = liveSpot ? nameOf(liveSpot) : '';
    shown = town.show(liveSpot, true);
    if (text && !liveSpot && !said && content && !live.resultFor(text)) live.update(text);
  } else if (next !== 'wait' || run.spot) shown = town.show(next === 'choose' ? null : run.spot || null);
  signs.side();
  signs.arrange();
  return shown;
}

/* ---------- back button: every step after home is a history entry ---------- */

const depth = () => (history.state && history.state.depth) || 0;

function go(next, { replace = false } = {}) {
  const state = { step: next, run: run.id, depth: depth() + (replace ? 0 : 1) };
  history[replace ? 'replaceState' : 'pushState'](state, '');
  return show(next);
}

function goHome({ keepText = true, message = '' } = {}) {
  if (!keepText) {
    field.value = '';
    $('send').classList.remove('ready');
    liveSpot = null;
    unclear = false;
    live.restart();
    run = { id: Date.now() };                     // the browser's forward button must not bring this visit back
  }
  homeNotice = message;
  const d = depth();
  if (d) history.go(-d); else show('home');
}

addEventListener('popstate', (e) => {
  const s = e.state;
  if (run.abort) run.abort.abort();
  const known = s && s.run === run.id && s.step !== 'wait' && s.step in draw && (s.step !== 'card' || run.answer || run.own);
  if (known && s.step !== 'home') {
    const from = step;
    show(s.step);
    // Coming from the card or from writing, the tile is up or the colours are back: put it down once more.
    if (s.step === 'question' && from !== 'question') town.show(run.spot, true, 'land');
    return;
  }
  show('home');
});

/* ---------- flow ---------- */

function cleanText(raw) {
  const t = raw.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
  return t.replace(/[\uD800-\uDBFF]$/, '');  // do not cut an emoji in half
}

async function submit(raw) {
  if (step !== 'home' || !content) return;
  const text = cleanText(raw);
  if (!text) {                                    // title and signs stay in view: no keyboard over them
    notice.textContent = T.nothing;
    motion.bounce(homeTitle, 'scale(1.04, .95)');
    return;
  }
  if (starterOf(text)) {
    notice.textContent = T.empty;
    field.focus();
    return;
  }
  field.blur();
  motion.typed(field);
  live.cancel();
  let result = live.resultFor(text);
  const mine = run = { id: Date.now(), text, abort: new AbortController() };
  history.replaceState({ step: 'home', run: run.id, depth: 0 }, '');
  if (result && result.status === 'match' && !talks(text)) { run.place = result.place; ownCard(false, result.topic); return; }
  if (result && result.status === 'match' && town.shows(spotOf(result.topic, result.place))) {
    run.topic = result.topic;
    run.spot = spotOf(result.topic, result.place);
    town.play('land');
    go('question');
    return;
  }
  if (result && result.status === 'unsure' && !result.candidates.length) { run.place = result.place; ownCard(false); return; }
  go('wait');
  if (!result) {
    try { result = await judge(text, content, mine.abort.signal); } catch { return; }
  }
  if (run !== mine || step !== 'wait') return;
  if (!result.failed) live.remember(text, result);

  run.place = result.place;
  if (result.status === 'match') return showTopic(result.topic, false);
  if (result.status === 'not_demand') return goHome({ message: T.notDemand });
  if (!result.candidates.length) return ownCard();
  run.candidates = result.candidates;
  run.failed = result.failed;
  go('choose', { replace: true });
}

// The visitor's own sentence goes onto the card. What it changes in the town comes up first.
async function ownCard(replace = true, topic = null) {
  const mine = run, from = step;
  run.own = true;
  run.topic = topic;
  run.spot = spotOf(topic, run.place);
  if (run.spot && !town.shows(run.spot)) {
    await town.show(run.spot);
    await wait(OWN_MS);                          // time to see the place before the card
    if (run !== mine || step !== from) return;
  }
  signs.putAway();
  go('card', { replace });
}

async function showTopic(id, fromChoice) {
  const mine = run;
  if (!talks(run.text)) return ownCard(!fromChoice, id);
  run.topic = id;
  run.spot = spotOf(id, run.place);
  await go('wait', { replace: !fromChoice });
  if (run !== mine || step !== 'wait') return;
  town.play('land');
  go('question', { replace: true });
}

/* ---------- town ---------- */

const town = (() => {
  let level = 0, api = null, failed = false, wanted = null, shown = null, again = false, after = '';  // topic ids, null = home view
  const ready = import('./town.js')
    .then((m) => m.createTown(townBox, { assetBase, reducedMotion, bubble: false, onFrame: () => signs.paint() }))
    .then((t) => { api = t; api.typed(level); signs.refit(); })
    .catch((e) => { console.warn('town unavailable', e); failed = true; signs.arrange(); });

  async function sync() {
    const id = wanted;
    const label = id ? nameOf(id) : '';
    stage.setAttribute('aria-label', id ? `동네 모형, ${label}` : '동네 모형');
    await ready;
    if (id !== wanted || (id === shown && !again)) return;
    const next = after;
    shown = id; again = false; after = '';
    if (failed) {
      flatBubble.textContent = label;
      flatBubble.hidden = !id;
      return;
    }
    try {
      const moved = id ? api.react(id, label) : api.reset();
      if (next) api[next]();
      await moved;
    } catch (e) { console.warn('town', e); }
  }
  let last = Promise.resolve();
  return {
    shows: (id) => id === shown,
    get failed() { return failed; },
    // Extra moves of the town (land, bloom); with reduced motion it only fades.
    typed(k) { level = k; if (api) api.typed(k); },
    play(move) { if (api && api[move]) api[move](); },
    anchor: (id, at) => (api ? api.anchor(id, at) : null),
    anchorTile: (name, at) => (api ? api.anchorTile(name, at) : null),
    pad: (padding) => { if (api) api.setPadding(padding); },
    // Resolves when the town has reacted, or after TOWN_WAIT_MS.
    // repeat: the visitor returns to a topic whose tile was put down; it comes up again. then: a move to follow it.
    show(id, repeat = false, then = '') {
      after = then;
      if (id !== wanted) { wanted = id; again = false; signs.point(id); last = sync(); }
      else if (repeat && id) { again = true; last = sync(); }
      return Promise.race([last, wait(TOWN_WAIT_MS)]);
    },
  };
})();

/* ---------- signs: poles and bubble point at a whole tile, never at a small object ---------- */

const signs = (() => {
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  let topic = null, timer = 0, pad = '0,0', size = { w: 0, h: 0 };
  let planted = false;

  // Middle of the topic's tile on the ground, its front corner and the top of what stands there, in px inside .app.
  const tileOf = (id) => measure((at) => town.anchor(id, at));
  function measure(anchor) {
    const front = anchor('front');
    if (!front) return null;
    const [top, bottom] = pad.split(',').map(Number), w = townBox.clientWidth, h = app.clientHeight - top - bottom;
    const half = 0.1 * Math.min(w, h / 0.72);    // half a tile's height on screen; the whole town is always in view
    const { x, y } = front, high = anchor().y;
    return { x, half, front: y, middle: y - half, top: Math.min(high, y - 1.6 * half) };
  }

  function putAway() {
    motion.shrink(bubble, `${bubble.style.getPropertyValue('--tail')} 120%`);
    bubble.hidden = true;
  }

  function point(id) {
    clearTimeout(timer);
    topic = null;
    putAway();
    motion.fold([pole]);
    pole.hidden = true;
    if (!id) return;
    timer = setTimeout(() => {
      if (town.failed) return;
      topic = id;
      bubble.firstElementChild.textContent = nameOf(id);
      paint();
    }, reducedMotion ? 0 : POINT_MS);
  }

  // Which layout the start screen uses, and how much of the stage its title and signs cover.
  function arrange() {
    planted = !starts.hidden && starts.dataset.mode === 'starters' && !town.failed && !app.classList.contains('kb')
      && app.clientHeight >= 560 && app.clientWidth >= 350 && app.clientWidth < app.clientHeight;
    app.classList.toggle('planted', planted);
    app.classList.toggle('low', stage.clientHeight < 300);  // little room: a smaller bubble hides less of the town
    app.classList.toggle('no-room', stage.clientHeight < 90);
    homeTitle.style.top = planted ? stage.offsetTop + 8 + 'px' : '';
    let above = stage.offsetTop, below = app.clientHeight - above - stage.offsetHeight;
    if (planted) {
      const tall = [0, 0, 0];
      $('chips').querySelectorAll('.btn').forEach((sign, i) => { tall[PLACES[i].row] = sign.offsetHeight; });
      above += homeTitle.offsetHeight + 8 + tall[0];
      below += tall[1] + tall[2];
    }
    const next = `${above},${below}`;
    if (next !== pad) {
      pad = next;
      town.pad({ top: above, bottom: below });
    }
    paint();
  }

  function paint() {
    if (!content) return;
    if (planted) plant();
    if (topic) hang();
  }

  function plant() {
    const w = app.clientWidth, z = stage.offsetHeight, floor = stage.offsetTop + z;
    const signs = [...$('chips').children].map((li, i) => {
      const [stem, sign] = li.children, p = PLACES[i];
      const at = measure((side) => town.anchorTile(p.tile, side)) || { x: w * p.x, middle: stage.offsetTop + z * p.y, half: 0 };
      return { stem, sign, at, tall: sign.offsetHeight, wide: sign.offsetWidth };
    });
    const row = (n) => signs[PLACES.findIndex((p) => p.row === n)];
    const place = (s, x, y, px, above) => {
      const { sign, stem, at, tall } = s;
      sign.style.left = x + 'px'; sign.style.top = y + 'px';
      sign.style.setProperty('--hang', px - x + 'px');
      stem.className = above ? 'stem down' : 'stem';
      const from = above ? y + tall - 2 : at.middle, to = above ? at.middle : y + 2;
      stem.style.left = px - 1.5 + 'px'; stem.style.top = from + 'px'; stem.style.height = Math.max(0, to - from) + 'px';
    };
    const [a, b, c] = [row(0), row(1), row(2)];
    const fitX = (s, share) => clamp(s.at.x - s.wide * share, 16, Math.max(16, w - 16 - s.wide));
    const onSign = (s, x, px) => clamp(px, x + 14, x + s.wide - 14);
    if (a) { const x = fitX(a, .2); place(a, x, homeTitle.offsetTop + homeTitle.offsetHeight + 10, onSign(a, x, a.at.x), true); }
    const low = c ? floor - c.tall - 10 : floor;
    let edge = 0;                                 // right edge of the upper sign: the pole of the lower one passes beside it
    if (b) { const x = fitX(b, .85); edge = x + b.wide; place(b, x, low - b.tall - 10, onSign(b, x, b.at.x), false); }
    if (c) { const x = fitX(c, .6), px = clamp(edge + 9, c.at.x, c.at.x + c.at.half * .8); place(c, x, low, onSign(c, x, px), false); }
  }

  function hang() {
    const at = tileOf(topic);
    if (!at) return;
    const w = townBox.clientWidth, x = clamp(at.x, 40, w - 40);
    if (step !== 'home' && pole.hidden) lean(x);
    // The pole ends at the last board that hangs on it.
    const boards = panel.querySelectorAll(panel.classList.contains('answered') && step === 'question' ? '#question' : step === 'question' ? '#answers .btn' : step === 'card' ? '#card' : '.ask, .step:not([hidden]) > .title');
    const seen = [...boards].filter((b) => b.offsetHeight);
    const end = seen.length ? (step === 'question' ? seen[seen.length - 1] : seen[0]).getBoundingClientRect().top - app.getBoundingClientRect().top + 4 : 0;
    pole.hidden = end <= at.front;
    pole.style.transform = `translate(${x - 1.5}px,${at.front - 2}px)`;
    pole.style.height = Math.max(0, end - at.front) + 'px';
    panel.style.setProperty('--hang', x - 16 + 'px');

    if (step === 'card') { bubble.hidden = true; return; }   // the card says the topic
    const fresh = bubble.hidden;
    bubble.hidden = false;
    if (fresh || size.key !== topic + app.className) size = { w: bubble.offsetWidth, h: bubble.offsetHeight, key: topic + app.className };
    const left = clamp(x - size.w / 2, 10, Math.max(10, w - size.w - 10));
    bubble.style.setProperty('--tail', clamp(x - left, 28, size.w - 28) + 'px');
    const y = Math.max(stage.offsetTop + 2, at.top - size.h - 22);
    bubble.style.transform = `translate(${left}px,${y}px)`;
  }

  const lean = (x) => panel.classList.toggle('right', x >= townBox.clientWidth / 2 - 12);

  new ResizeObserver(() => arrange()).observe(panel);
  new ResizeObserver(() => arrange()).observe(app);
  document.fonts?.ready.then(() => { size = {}; arrange(); });

  return {
    point, arrange, paint, putAway,
    refit() { pad = '0,0'; arrange(); },          // the town has just arrived and knows no padding yet
    // Boards of a new step hang on the side where the pole stands.
    side() { const at = topic && tileOf(topic); if (at) lean(at.x); else panel.classList.remove('right'); },
  };
})();

/* ---------- input ---------- */

let composing = false;
field.addEventListener('compositionstart', () => { composing = true; });
// Safari and Chrome on a Mac send the Enter that ends a Hangul syllable just after compositionend.
field.addEventListener('compositionend', () => { setTimeout(() => { composing = false; }, 50); });
field.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.isComposing || composing || e.keyCode === 229) return;
  e.preventDefault();
  if (!e.repeat) submit(field.value);
});
// Android keyboards often report Enter only here. A line break is never inserted.
field.addEventListener('beforeinput', (e) => {
  if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
  e.preventDefault();
  if (!e.isComposing && !composing) submit(field.value);
});
field.addEventListener('input', () => {
  motion.typed(field);
  typed();
  soften(field.value);
});

function typed() {
  const text = cleanText(field.value);
  if (run.text && text !== run.text) {            // another sentence now: the old visit is over, also for the forward button
    run.abort?.abort();
    run = { id: Date.now() };
  }
  if (!content) { signs.arrange(); return; }
  const ready = !!text && !starterOf(text);
  if (ready && !$('send').classList.contains('ready')) motion.bounce($('send').firstElementChild, 'scale(1.18)');
  $('send').classList.toggle('ready', ready);
  if (!text) live.restart();
  live.update(text);
  if (!text || content.starters.some((s) => s.text.startsWith(text))) react(null, 'match');
  notice.textContent = quietNotice();
  syncStarts();
  signs.arrange();
}

const starterOf = (text) => content.starters.find((s) => s.text === text);

// The quiet line above the field while writing.
function quietNotice() {
  if (field.value.length >= MAX_CHARS) return T.full;
  return unclear && field.value ? T.keepWriting : '';
}

// The town answers while the visitor is still typing; `state` is explained in api.js.
function react(id, state) {
  if (step !== 'home') return;
  if (state === 'closed') motion.bounce($('send').firstElementChild, 'scale(1.18)');  // only the button can go on from here
  else unclear = state === 'unsure';
  if (unclear && state === 'unsure') motion.bounce(townBox, 'translateY(2px)');       // heard, but not clear yet
  notice.textContent = quietNotice();
  if (id === undefined || id === liveSpot) return;
  liveSpot = id;
  $('heard').textContent = id ? nameOf(id) : '';
  town.show(id);
}

function chips(title, buttons, starters) {
  lockUntil = performance.now() + TAP_LOCK_MS;
  homeTitle.textContent = title;
  $('chips').replaceChildren(...buttons.map((b) => {
    const li = document.createElement('li'), stem = document.createElement('i');
    stem.className = 'stem';
    if (starters) b.classList.add('blank');
    li.append(stem, b);
    return li;
  }));
}

// What stands on the start screen follows from the field alone, whatever way led there:
// empty: title and starters; a starter: its endings; anything else: nothing beside the sentence.
let startsShown = '';
function syncStarts() {
  const text = cleanText(field.value);
  let mode = 'none';
  if (step === 'home' && content) {
    if (!text) mode = 'starters';
    else if (begun && document.activeElement !== field
      && (text === begun.text || begun.endings.some((e) => text === `${begun.text} ${e.text}`))) mode = 'endings';
  }
  const key = mode === 'endings' ? mode + begun.text : mode;
  if (key !== startsShown) {
    startsShown = key;
    starts.hidden = mode === 'none';
    starts.dataset.mode = mode;
    if (mode === 'starters') drawStarters();
    if (mode === 'endings') drawEndings(begun);
  }
  drawHint(mode === 'endings' ? null : content && starterOf(text));
  grow();
}

// The field is one line high and grows upwards with its text, up to three lines; then it scrolls.
const MAX_LINES = 3;
function grow() {
  if ($('ask').classList.contains('types')) return;   // meanwhile the typing sets the height
  const at = field.scrollTop, set = (n) => $('ask').style.setProperty('--lines', n);
  set(1);
  const lines = Math.min(MAX_LINES, Math.round(field.scrollHeight / parseFloat(getComputedStyle(field).lineHeight)));
  set(Math.max(1, lines));
  field.scrollTop = field.selectionEnd === field.value.length ? field.scrollHeight : at;   // the line being written stays in view
}

// After a starter, an example ending stands in grey behind the cursor until the first letter. It is never part of the text.
function drawHint(starter) {
  hint.hidden = !starter;
  if (!starter) return;
  hint.firstElementChild.textContent = /\s$/.test(field.value) ? field.value : field.value + ' ';
  const two = 2 * parseFloat(getComputedStyle(hint).lineHeight) + 1;
  const fits = starter.endings.find((e) => {
    hint.lastElementChild.textContent = e.text;
    return hint.offsetHeight <= two;
  });
  if (!fits && starter.endings.length) hint.lastElementChild.textContent = starter.endings[0].text;
}

function drawStarters() {
  chips(T.starters, content ? content.starters.map((s) => button(s.text, (e) => start(s, e.currentTarget))) : [], true);
}

function start(starter, sign) {
  const li = sign.parentElement, others = [...$('chips').children].filter((x) => x !== li);
  motion.slip(sign, $('ask'), dip);
  motion.fold([li.firstElementChild]);
  motion.fall(others.flatMap((x) => [...x.children]));
  begun = starter;
  live.restart();
  write(starter.text + ' ');
}

// Puts words into the field for the visitor; they are seen being typed.
function write(text) {
  const before = field.value;
  field.value = text;
  typed();
  motion.type(field, before, text, () => { grow(); if ($('send').classList.contains('ready')) motion.bounce($('send').firstElementChild, 'scale(1.18)'); }, soften);
}
// The more is written, the more the town around goes out of focus; erasing brings it back.
const soften = (text) => town.typed(1 - Math.exp(-cleanText(text).length / SOFT_CHARS));
const dip = () => motion.bounce($('ask'), 'scale(1.02, .95)');

// The endings are tapped; typing one's own works too.
function drawEndings(starter) {
  chips(T.endings, starter.endings.map((e) => button(e.text, (tap) => {
    const text = `${starter.text} ${e.text}`;
    if (field.value === text) return;
    motion.slip(tap.currentTarget, $('ask'), dip);
    write(text);
  })), false);
}
$('other').addEventListener('click', () => write(''));

// The whole capsule is the field: a tap beside the line starts writing too.
$('ask').addEventListener('click', (e) => { if (!e.target.closest('.send') && e.target !== field) field.focus(); });
// Going on after a starter: a tap puts the cursor into it or before its last space, and the first word would stick there.
document.addEventListener('selectionchange', () => {
  const end = field.value.length;
  if (begun && document.activeElement === field && field.value === begun.text + ' '
    && field.selectionStart === field.selectionEnd && field.selectionEnd < end) field.setSelectionRange(end, end);
});
// Keep focus in the field until the click arrives, or the closing keyboard moves the button away.
$('send').addEventListener('mousedown', (e) => e.preventDefault());
$('ask').addEventListener('submit', (e) => { e.preventDefault(); submit(field.value); });

// Only a second tap on the same spot is part of a double tap; a quick tap elsewhere counts.
let lastTap = { x: -99, y: -99 };
app.addEventListener('click', (e) => {
  if (!e.detail) return;
  const near = Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < DOUBLE_TAP_PX;
  if (near && performance.now() < lockUntil) { e.preventDefault(); e.stopPropagation(); return; }
  lastTap = { x: e.clientX, y: e.clientY };
}, true);
panel.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]');
  if (!act) return;
  motion.fold([...act.closest('.step').querySelectorAll('.title, .said, .btn:not(.send), .card')]);
  goHome({ keepText: act.dataset.act === 'rewrite' });
});

$('logo').addEventListener('click', () => {
  if (!content) return;
  field.blur();
  motion.typed(field);
  goHome({ keepText: false });
});

/* ---------- visible area and keyboard ---------- */

const vv = window.visualViewport;
const fullHeights = {};                          // largest height seen at each width
const KEYBOARD_PX = 160;                         // browser bars that come and go are lower than this
// Inside a frame on a phone nobody tells this page about the keyboard: the outer page is just pushed up. While the
// field has focus, the app then keeps to the lowest part of the frame, about what an open keyboard leaves in view.
const framed = window.self !== window.top && (navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches);
const SEEN_IN_FRAME = 0.47;                      // share of the screen height, measured on an iPhone with its key bar

function fit() {
  if (vv && Math.abs(vv.scale - 1) > 0.01) return;  // pinch zoom, not the keyboard
  let height = vv ? vv.height : innerHeight, top = vv ? Math.max(0, vv.offsetTop) : 0;
  const full = fullHeights[innerWidth] = Math.max(fullHeights[innerWidth] || 0, height, vv ? 0 : innerHeight);
  const writing = document.activeElement === field;
  let kb = writing && height < full - KEYBOARD_PX;
  const seen = Math.round(Math.max(screen.height, screen.width) * SEEN_IN_FRAME);
  if (framed && writing && !kb && innerHeight > innerWidth && height > seen) {
    top += height - seen; height = seen; kb = true;
  }
  app.classList.toggle('kb', kb);
  const root = document.documentElement.style;
  root.setProperty('--vv-height', height + 'px');
  root.setProperty('--vv-top', top + 'px');
  signs.arrange();
}
if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }
addEventListener('resize', fit);
field.addEventListener('focus', () => { syncStarts(); fit(); });
field.addEventListener('blur', () => { setTimeout(() => { scrollTo(0, 0); syncStarts(); fit(); }, 50); });
fit();

/* ---------- start ---------- */

loadContent(contentBase).then((c) => {
  content = c;
  live = createLive(c, react);
  getPass($('check'));
  syncStarts();
  signs.arrange();
  if (field.value) typed();  // text kept by the browser, or typed before the content came
});
if (depth()) history.go(-depth());  // reloaded in the middle of a visit
