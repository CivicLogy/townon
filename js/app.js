import { createLive, judge } from './api.js';
import { createMotion } from './motion.js';
import { loadContent } from './recorded.js';

const MAX_CHARS = 100;
const TOWN_WAIT_MS = 2500;  // the flow moves on even if the town is still loading or moving
const TAP_LOCK_MS = 350;    // the second tap of a double tap must not hit the next screen's button
const POINT_MS = 420;       // pole and bubble come while the town is still finishing its turn
const NEIGHBOR_MS = 450;    // the neighbour speaks up after the tile has landed; the question follows (app.css)
const REPLY_MS = 950;       // time to see the answer land in the neighbour's bubble before the card comes
const SEND_MS = 900;        // time to read the chosen words in the chat field before they are sent
const HOUSES = ['home', 'villa', 'apartment'];   // tiles where a neighbour can live
const STEP_BACK = 0.6;      // size of the topic's bubble while the neighbour speaks; --step-back in app.css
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
const pole = $('pole'), bubble = $('bubble'), neighbor = $('neighbor'), worry = $('worry'), homeTitle = $('home-title');
const views = [...document.querySelectorAll('[data-view]')];
const assetBase = new URL('../assets/', import.meta.url).href;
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
let liveTopic = null;  // what the town shows for the sentence being typed
let unclear = false;   // the judge has read that sentence and found no clear topic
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
  otherStarter: '문장 바꾸기',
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
    $('wait-title').textContent = run.topic ? `${topicOf(run).name} 이야기군요` : T.waiting;
  },
  choose() {
    $('choose-title').textContent = run.failed ? T.chooseFailed : T.choose;
    $('candidates').replaceChildren(...run.candidates.map((id) =>
      button(content.topics.get(id).name, (e) => pick('choose', e.currentTarget, (g) => { showTopic(id, true); motion.fly(g, $('wait-title')); }))));
    clearPick('choose');
  },
  question() {
    const topic = topicOf(run);
    run.answer = null;
    panel.classList.remove('answered');
    $('answers').replaceChildren(...topic.answers.map((a) => button(a.text, (e) => pick('question', e.currentTarget, (g) => answer(a, g)))));
    clearPick('question');
    signs.neighbor(topic.neighbor);
  },
  card() {
    const topic = topicOf(run);
    $('card-want').textContent = topic.name;
    // The wish and its condition each begin on a line of their own.
    $('card-line').replaceChildren(...run.answer.card.split(/(?<=\.) (?=단,)/).flatMap((part, i) => {
      const s = document.createElement('span');
      s.textContent = part;
      return i ? [' ', s] : [s];
    }));
  },
};

// The chosen answer flies to the neighbour, who takes it in without a word (nothing here can judge or answer it); then the card comes.
function answer(chosen, g) {
  if (run.answer) return;
  const mine = run;
  run.answer = chosen;
  panel.classList.add('answered');
  signs.hear();
  motion.feed(g, neighbor.firstElementChild, () => signs.take());
  setTimeout(() => {
    if (run !== mine || step !== 'question' || run.answer !== chosen) return;   // gone back meanwhile
    signs.putAway();
    go('card');
  }, REPLY_MS);
}

/* The chat field stays on screen where nothing has to be written: a numbered board fills it in, and after SEND_MS it is sent by itself. */

const picks = {};      // step -> what sending does; empty until a board was tapped
const barOf = (name) => panel.querySelector(`[data-pick=${name}]`);
const listOf = (name) => $(name === 'choose' ? 'candidates' : 'answers');

function setPick(name, text) {
  const typed = barOf(name).firstElementChild;
  typed.classList.remove('two');
  typed.textContent = text;
  typed.classList.toggle('two', typed.scrollWidth > typed.clientWidth);
}

function clearPick(name) {
  picks[name] = null;
  setPick(name, '');
  barOf(name).lastElementChild.classList.remove('ready');
}

function pick(name, board, send) {
  if (picks[name] || (name === 'question' && run.answer)) return;
  const bar = barOf(name), mine = run;
  picks[name] = send;
  if (name === 'question') signs.hear();
  listOf(name).querySelectorAll('.btn').forEach((b) => b.classList.toggle('picked', b === board));
  setPick(name, board.textContent);
  bar.lastElementChild.classList.add('ready');
  motion.fly(motion.ghost(board), bar.firstElementChild, () => motion.bounce(bar, 'scale(1.03, .94)'));
  setTimeout(() => {
    if (picks[name] !== send || run !== mine || step !== name) return;   // sent by hand, or gone back meanwhile
    motion.bounce(bar.lastElementChild.firstElementChild, 'scale(1.3)');
    sendPick(name);
  }, SEND_MS);
}

function sendPick(name) {
  const send = picks[name], boards = [...listOf(name).querySelectorAll('.btn')];
  if (!send) { boards.forEach((b) => motion.bounce(b, 'scale(1.05, .95)')); return; }
  const g = motion.ghost(barOf(name).firstElementChild);
  motion.fall(boards);
  clearPick(name);
  send(g);
}
for (const name of ['choose', 'question']) barOf(name).addEventListener('click', (e) => { if (e.target.closest('.send') || !picks[name]) sendPick(name); });

const topicOf = (r) => content.topics.get(r.topic);

function show(next, focus = true) {
  step = next;
  app.dataset.step = next;
  lockUntil = performance.now() + TAP_LOCK_MS;
  document.querySelectorAll('[data-said]').forEach((el) => { el.textContent = run.text || ''; });
  const text = cleanText(field.value), said = !!homeNotice;
  if (next === 'home') {
    // Back at a sentence: the town goes on with what was understood last.
    if (!text) liveTopic = null; else if (text === run.text) liveTopic = run.topic || null;
    if (liveTopic) unclear = false;
    if (!liveTopic) signs.point(null);   // before the start signs are laid out
  }
  if (next !== 'question') signs.neighbor(null);
  draw[next]();
  views.forEach((v) => { v.hidden = v.dataset.view !== next; });
  syncStarts();
  panel.scrollTop = 0;
  if (focus) (next === 'home' ? homeTitle : views.find((v) => !v.hidden).querySelector('.title')).focus({ preventScroll: true });
  if (next === 'card') town.play('bloom');
  let shown = null;                               // waiting without a topic: the town stays as it is until the answer
  if (next === 'home') {
    $('heard').textContent = liveTopic ? content.topics.get(liveTopic).name : '';
    shown = town.show(liveTopic, true);
    if (text && !liveTopic && !said && content && !live.resultFor(text)) live.update(text);
  } else if (next !== 'wait' || run.topic) shown = town.show(next === 'choose' ? null : run.topic);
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
    liveTopic = null;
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
  const known = s && s.run === run.id && s.step !== 'wait' && s.step in draw && (s.step !== 'card' || run.answer);
  if (known && s.step !== 'home') {
    const from = step;
    show(s.step);
    // Coming from the card or from writing, the tile is up or the colours are back: put it down once more.
    if (s.step === 'question' && from !== 'question') town.show(run.topic, true, 'land');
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
  live.cancel();
  let result = live.resultFor(text);
  const mine = run = { id: Date.now(), text, abort: new AbortController() };
  history.replaceState({ step: 'home', run: run.id, depth: 0 }, '');
  if (result && result.status === 'match' && town.shows(result.topic)) {
    run.topic = result.topic;
    town.play('land');
    go('question');
    return;
  }
  go('wait');
  if (!result) {
    try { result = await judge(text, content, mine.abort.signal); } catch { return; }
  }
  if (run !== mine || step !== 'wait') return;
  if (!result.failed) live.remember(text, result);

  if (result.status === 'match') return showTopic(result.topic, false);
  if (result.status === 'not_demand') return goHome({ message: T.notDemand });
  run.candidates = result.candidates;
  run.failed = result.failed;
  go('choose', { replace: true });
}

async function showTopic(id, fromChoice) {
  const mine = run;
  run.topic = id;
  await go('wait', { replace: !fromChoice });
  if (run !== mine || step !== 'wait') return;
  town.play('land');
  go('question', { replace: true });
}

/* ---------- town ---------- */

const town = (() => {
  let api = null, failed = false, wanted = null, shown = null, again = false, after = '';  // topic ids, null = home view
  const ready = import('./town.js')
    .then((m) => m.createTown(townBox, { assetBase, reducedMotion, bubble: false, onFrame: () => signs.paint() }))
    .then((t) => { api = t; signs.refit(); })
    .catch((e) => { console.warn('town unavailable', e); failed = true; signs.arrange(); });

  async function sync() {
    const id = wanted;
    const label = id ? content.topics.get(id).name : '';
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
    // Extra moves of the town (tap, land, bloom); with reduced motion it only fades.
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
  let house = null, speaks = 0, front = null;     // the neighbour's tile, the timer until they speak, the topic's bubble as seen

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
      bubble.firstElementChild.textContent = content.topics.get(id).name;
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
    if (!neighbor.hidden && !town.failed) above += neighbor.offsetHeight + (stage.clientHeight < 300 ? -14 : 12);   // the town makes room for the neighbour's words; on a small phone they lie over its far edge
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
    front = null;
    if (topic) hang();
    if (!neighbor.hidden && !speaks) speak();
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
    // While the neighbour speaks, the topic's bubble is smaller and shrinks towards the tip of its tail.
    const k = neighbor.hidden ? 1 : STEP_BACK, tail = clamp(x - left, 28, size.w - 28);
    const y = Math.max(stage.offsetTop + 2 - (size.h + 20) * (1 - k), at.top - size.h - 22), tip = y + size.h + 20;
    bubble.style.transform = `translate(${left}px,${y}px)`;
    front = { left: left + tail * (1 - k), right: left + tail + (size.w - tail) * k, top: tip - (size.h + 20) * k };
  }

  /* The neighbour: words from another house, never from the topic's own tile. */

  function neighborSays(text) {
    clearTimeout(speaks); speaks = 0;
    if (!text) {
      if (!neighbor.classList.contains('waits')) motion.shrink(neighbor, `${neighbor.style.getPropertyValue('--tail')} 100%`);
      neighbor.hidden = true; house = null;
      return;
    }
    worry.textContent = text;
    neighbor.hidden = false; house = null;
    neighbor.firstElementChild.removeAttribute('style');
    neighbor.classList.add('waits');              // takes its room at once, is seen when its turn comes
    speaks = setTimeout(comeUp, reducedMotion ? 1 : NEIGHBOR_MS);
  }
  function comeUp() {
    clearTimeout(speaks); speaks = 0;
    neighbor.classList.remove('waits');
    paint();
  }

  // The house whose line to the bubble stays clear of the topic's bubble, then the one farthest to the side.
  function findHouse() {
    const own = topic && town.anchor(topic, 'front'), middle = front ? (front.left + front.right) / 2 : 0;
    const list = HOUSES.map((name) => ({ name, at: measure((side) => town.anchorTile(name, side)) }))
      .filter(({ at }) => at && !(own && Math.hypot(at.x - own.x, at.front - own.y) < 4))
      .map(({ name, at }) => ({ name, clear: !front || at.x < front.left - 10 || at.x > front.right + 10 || at.top < front.top - 24, side: Math.abs(at.x - middle) }));
    list.sort((a, b) => b.clear - a.clear || b.side - a.side);
    return list.length ? list[0].name : null;
  }

  function speak() {
    const w = townBox.clientWidth, wide = neighbor.offsetWidth, tall = neighbor.offsetHeight, ceiling = stage.offsetTop + 2;
    if (!town.failed && topic && !house) house = findHouse();
    const at = house && measure((side) => town.anchorTile(house, side));
    neighbor.classList.toggle('homeless', !at);
    if (!at) { neighbor.style.transform = `translate(${Math.max(10, (w - wide) / 2)}px,${ceiling}px)`; return; }
    const x = clamp(at.x - wide / 2, 10, Math.max(10, w - wide - 10));
    const under = front && front.right > x && front.left < x + wide ? front.top - 6 - tall : Infinity;
    const y = Math.max(ceiling, Math.min(at.top - tall - 16, under));
    const tail = clamp(at.x - x, 26, wide - 26), crosses = front && at.x > front.left - 8 && at.x < front.right + 8;
    const reach = Math.min(at.top + 3, crosses ? front.top - 2 : Infinity) - y - tall;
    neighbor.style.setProperty('--tail', tail + 'px');
    neighbor.style.setProperty('--reach', clamp(reach, 12, 150) + 'px');
    neighbor.style.transform = `translate(${x}px,${y}px)`;
  }
  const lean = (x) => panel.classList.toggle('right', x >= townBox.clientWidth / 2 - 12);

  new ResizeObserver(() => arrange()).observe(panel);
  new ResizeObserver(() => arrange()).observe(app);
  document.fonts?.ready.then(() => { size = {}; arrange(); });

  return {
    point, arrange, paint, putAway,
    neighbor: neighborSays,
    // An answer is on its way: the neighbour is there to take it, however fast the visitor was.
    hear() { if (speaks) comeUp(); },
    take() { motion.bounce(neighbor.firstElementChild, 'translateY(9px) scale(1.1, .74)'); },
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
  motion.bounce(pole.firstElementChild, 'translateY(4px) scaleX(1.7)');
  motion.bounce(bubble.firstElementChild, 'scale(1.035, .965)');
  town.play('tap');
  typed();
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
  if (unclear && state === 'unsure') motion.bounce(townBox, 'translateY(7px)');       // heard, but not clear yet
  notice.textContent = quietNotice();
  if (id === undefined || id === liveTopic) return;
  liveTopic = id;
  $('heard').textContent = id ? content.topics.get(id).name : '';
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
// empty: title and starters; a starter without a server: its endings; anything else: nothing beside the sentence.
let startsShown = '';
function syncStarts() {
  const text = cleanText(field.value);
  let mode = 'none';
  if (step === 'home' && content) {
    if (!text) mode = 'starters';
    else if (live.offline && begun && document.activeElement !== field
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
}

// After a starter, an example ending stands in grey behind the cursor until the first letter. It is never part of the text.
function drawHint(starter) {
  hint.hidden = !starter;
  if (!field.value) $('ask').classList.remove('three');
  if (!starter) return;
  $('ask').classList.remove('three');
  hint.firstElementChild.textContent = /\s$/.test(field.value) ? field.value : field.value + ' ';
  const fits = starter.endings.find((e) => {
    hint.lastElementChild.textContent = e.text;
    return hint.scrollHeight <= hint.clientHeight + 1;
  });
  if (fits || !starter.endings.length) return;
  hint.lastElementChild.textContent = starter.endings[0].text;
  $('ask').classList.add('three');               // narrow phone, long starter: a third line, kept while this sentence is written
}

function drawStarters() {
  chips(T.starters, content ? content.starters.map((s) => button(s.text, (e) => start(s, e.currentTarget))) : [], true);
}

function start(starter, sign) {
  const li = sign.parentElement, others = [...$('chips').children].filter((x) => x !== li);
  const g = motion.ghost(sign);
  motion.fold([li.firstElementChild]);
  motion.fall(others.flatMap((x) => [...x.children]));
  begun = starter;
  field.value = starter.text + ' ';
  live.restart();
  typed();
  motion.fly(g, field, () => motion.bounce($('ask'), 'scale(1.03, .94)'));
  if (live.offline) return;
  field.focus();  // inside the tap, or iOS does not open the keyboard
  field.setSelectionRange(field.value.length, field.value.length);
}

// Without a server the endings are tapped instead of typed. Typing still works.
function drawEndings(starter) {
  const other = button(T.otherStarter, () => {
    field.value = '';
    typed();
  });
  other.classList.add('btn-quiet');
  chips(T.endings, [
    ...starter.endings.map((e) => button(e.text, (tap) => {
      motion.fly(motion.ghost(tap.currentTarget), field, () => motion.bounce($('ask'), 'scale(1.03, .94)'));
      field.value = `${starter.text} ${e.text}`;
      typed();
    })),
    other,
  ], false);
}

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
  syncStarts();
  signs.arrange();
  if (field.value) typed();  // text kept by the browser, or typed before the content came
});
if (depth()) history.go(-depth());  // reloaded in the middle of a visit
