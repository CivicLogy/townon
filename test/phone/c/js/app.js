import { createLive, judge, getPass } from './api.js';
import { createMotion } from './motion.js';
import { loadContent, recordedResult, spotOf } from './recorded.js';

const MAX_CHARS = 100;
const TOWN_WAIT_MS = 2500;  // the flow moves on even if the town is still loading or moving
const TAP_LOCK_MS = 350;    // the second tap of a double tap must not hit the next screen's button
const POINT_MS = 200;       // pole and bubble come while the town is still finishing its turn
const LEAVE_S = 0.16;       // s in which what stood on the screen leaves, before the next things arrive (--wait in app.css)
const ENTER_MS = 1900;      // the boards of a step are all there by then
const AWAIT_MS = 1200;      // the start signs wait this long for the town before they stand without it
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
const assetBase = new URL('../../../../assets/', import.meta.url).href;
const contentBase = new URL('../content/', import.meta.url).href;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// What stands above a chat field and moves over when the field changes its height.
const motion = createMotion(app, { above: (bar) => (bar.id === 'ask' ? [notice, starts] : [...bar.parentElement.children].filter((el) => el !== bar)) });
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
  nothing: '바라는 점을 먼저 써 주세요',
  full: '100자까지 쓸 수 있어요',
  starters: '하나를 골라 이어 써 보세요',
  keepWriting: '떠오르는 대로 이어 써 보세요',
  endings: '예시에서 골라도 돼요',
  other: '이 중에는 없어요',
};

// The line above the field. When it comes or goes, the list above it moves over instead of jumping; going, it folds away.
function say(text) {
  if (notice.textContent === text) return;
  if (!notice.textContent === !text) { notice.textContent = text; return; }
  if (!text) motion.fold([notice], true);
  motion.glide([starts], () => { notice.textContent = text; });
}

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
    say(homeNotice || quietNotice());
    homeNotice = '';
  },
  wait() {
    $('wait-title').textContent = run.spot ? `${nameOf(run.spot)} 이야기군요` : T.waiting;
  },
  choose() {
    $('choose-title').textContent = run.failed ? T.chooseFailed : T.choose;
    $('candidates').replaceChildren(...run.candidates.map((id) =>
      button(content.topics.get(id).name, (e) => pick('choose', e.currentTarget, (g) => { showTopic(id, true); motion.feed(g, $('wait-title')); }))),
    button(T.other, (e) => pick('choose', e.currentTarget, (g) => { motion.lift(g); ownCard(); })));   // no topic takes these words in
    number('choose');
    clearPick('choose');
  },
  question() {
    const topic = topicOf(run);
    run.answer = null;
    $('answers').replaceChildren(...topic.answers.map((a) => button(a.text, (e) => pick('question', e.currentTarget, (g) => answer(a, g)))));
    number('question');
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
const typedOf = (bar) => bar.querySelector('.typed'), sendOf = (bar) => bar.querySelector('.send');
// Each board carries its number itself (app.css), so its copy keeps it when the board leaves.
const number = (name) => [...listOf(name).children].forEach((b, i) => { b.dataset.n = i + 1; });

function clearPick(name) {
  picks[name] = null;
  typedOf(barOf(name)).textContent = '';
  sendOf(barOf(name)).classList.remove('ready');
  barOf(name).classList.remove('kept');
}

// The tapped board is marked and its words are typed into the field. Nothing flies: the board stays where it is.
function pick(name, board, send) {
  if (board.classList.contains('picked') || (name === 'question' && run.answer)) return;
  const bar = barOf(name), typed = typedOf(bar), before = typed.textContent, button = sendOf(bar);
  picks[name] = send;
  bar.classList.toggle('kept', button.classList.contains('ready'));   // already ready: the button stays blue while the other words are typed
  motion.resize(bar, () => {                      // long words take a second line
    listOf(name).querySelectorAll('.btn').forEach((b) => b.classList.toggle('picked', b === board));
    typed.textContent = board.textContent;
  });
  button.classList.add('ready');
  motion.bounce(bar, 'scale(1.02, .96)');
  motion.type(typed, before, board.textContent, () => motion.bounce(button.firstElementChild, 'scale(1.3)'));
}

function sendPick(name) {
  const bar = barOf(name), send = picks[name], boards = [...listOf(name).querySelectorAll('.btn')];
  if (!send) { boards.forEach((b) => motion.bounce(b, 'scale(1.05, .95)')); return; }
  motion.typed(typedOf(bar));
  const g = motion.ghost(typedOf(bar));
  motion.fall(boards);
  motion.fade([bar.parentElement.querySelector('.btn-quiet')]);
  panel.classList.add('answered');                // boards and link are gone from here on; their copies leave
  signs.paint();                                  // the pole lets go of them
  motion.resize(bar, () => clearPick(name));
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

// What stands on the screen leaves as copies, before anything changes. The capsule of the chat field stays where the
// next step has one in the same place; its words were sent. Returns how many things left.
function leave(next) {
  const old = views.find((v) => !v.hidden), bar = old.querySelector('.ask'), boards = [], words = [];
  for (const el of old.children) {
    if (el === bar) continue;
    if (el.matches('.choices')) boards.push(...el.children);
    else (el.matches('.btn-quiet') ? words : boards).push(el);
  }
  let n = motion.fold(boards) + motion.fade(words);
  if (bar && next === 'card') motion.fade([bar.querySelector('.pad'), sendOf(bar), typedOf(bar)]);   // the button takes its place
  if (step === 'home') n += leaveStarts() + motion.sent(field, field.value);                         // after the capsule: its words lie on it
  return n;
}

function show(next, focus = true) {
  const from = step, sent = from === 'home' && next !== 'home' && $('send').classList.contains('ready');
  // Where the upper edge of the capsule is seen now; it may still be gliding after its layout.
  const bar = views.find((v) => !v.hidden)?.querySelector('.ask'), top = bar && bar.offsetWidth ? bar.querySelector('.pad').getBoundingClientRect().top : null;
  const left = next !== from && leave(next);
  if (next !== from) {
    app.style.setProperty('--wait', left ? LEAVE_S + 's' : '0s');
    panel.dataset.from = from;
    // Back from the card the visitor knows the question: it does not take its time once more.
    panel.style.setProperty('--tell', from === 'card' ? '.16s' : '');
    panel.style.setProperty('--ask', from === 'card' ? '.3s' : '');
  }
  panel.classList.remove('answered');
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
  const now = views.find((v) => !v.hidden).querySelector('.ask');
  if (now && now !== bar && top !== null) motion.carry(now, top);
  // The send button was blue a moment ago and is the same button to the eye: it cools down instead of switching.
  const button = sent && !reducedMotion && views.find((v) => !v.hidden).querySelector('.pick .send');
  if (button) button.animate([{ backgroundColor: '#005eb8' }, { backgroundColor: '#c3c8ce' }], { duration: 260, easing: 'ease-out' });
  syncStarts();
  if (left) app.style.setProperty('--wait', LEAVE_S + 's');   // the start screen comes after what left this step, too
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
  if (next !== from) signs.follow(ENTER_MS, left ? LEAVE_S * 1000 : 0);   // before the pole is drawn for the new step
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
    if (step === 'home') motion.sent(field, field.value);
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
    say(T.nothing);
    motion.bounce(homeTitle, 'scale(1.04, .95)');
    return;
  }
  if (starterOf(text)) {
    say(T.empty);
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
    .then((m) => m.createTown(townBox, { assetBase, reducedMotion, bubble: false, onFrame: () => signs.paint(), onCalm: motion.calm, calm: /[?&]calm\b/.test(location.search) }))
    .then((t) => { api = t; api.typed(level); signs.refit(); stand(); })
    .catch((e) => { console.warn('town unavailable', e); failed = true; signs.arrange(); stand(); });
  // Poles and signs of the start screen come when the tiles they stand on are there. A slow network does not hold
  // them back for long; if the town arrives after them, they are planted once more, now on their tiles.
  app.classList.add('await');
  const stand = () => {
    if (!app.classList.contains('await')) { app.classList.add('await'); void app.offsetWidth; }
    app.classList.remove('await');
  };
  setTimeout(() => app.classList.remove('await'), AWAIT_MS);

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
    path: (id) => (api ? api.path(id) : null),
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
    return front && spread(front, anchor());
  }
  function spread(front, up, zoom = 1) {
    const [top, bottom] = pad.split(',').map(Number), w = townBox.clientWidth, h = app.clientHeight - top - bottom;
    const half = 0.1 * Math.min(w, h / 0.72) * zoom;    // half a tile's height on screen; the whole town is always in view
    const { x, y } = front, high = up.y;
    return { x, half, front: y, middle: y - half, top: Math.min(high, y - 1.6 * half) };
  }

  // Where a tile is now, for the copies of what leaves it: they stay on their tile while the town moves (motion.js, ride).
  const whereIs = (anchor) => () => { const at = measure(anchor); return at && { x: at.x, y: at.front }; };
  const here = () => { const old = topic; return old && whereIs((at) => town.anchor(old, at)); };   // the tile of the topic shown now

  function putAway(spot = here()) {
    motion.shrink(bubble, `${bubble.style.getPropertyValue('--tail')} 120%`, spot);
    bubble.hidden = true;
  }

  function point(id) {
    clearTimeout(timer);
    const spot = here();
    topic = null;
    putAway(spot);
    motion.retract(pole, 'top', spot);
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
    const will = !starts.hidden && starts.dataset.mode === 'starters' && !town.failed && !app.classList.contains('kb')
      && app.clientHeight >= 560 && app.clientWidth >= 350 && app.clientWidth < app.clientHeight;
    // The same signs change between standing in the town and hanging in a list (keyboard): they leave the one and come in the other.
    if (will !== planted && !startsFresh && !starts.hidden && starts.dataset.mode === 'starters' && app.classList.contains('on')) {
      app.style.setProperty('--wait', leaveStarts(null, true) ? LEAVE_S + 's' : '0s');
      startsLeft = false;                         // they are back in the other layout and leave again when their time comes
    }
    startsFresh = false;
    planted = will;
    app.classList.toggle('planted', planted);
    small(stage.clientHeight < 300);              // little room: a smaller bubble hides less of the town
    app.classList.toggle('no-room', stage.clientHeight < 90);
    put('title', homeTitle, 'top', planted ? stage.offsetTop + 8 + 'px' : '');
    app.classList.add('on');                      // the title has its place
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

  // The bubble changes its size in one step of the layout; to the eye it grows or shrinks on its tail.
  function small(low) {
    if (low === app.classList.contains('low')) return;
    const words = bubble.firstElementChild, was = bubble.hidden ? 0 : words.offsetHeight;
    app.classList.toggle('low', low);
    const now = was && words.offsetHeight;
    if (now && now !== was && !reducedMotion)
      words.animate([{ transform: `scale(${(was / now).toFixed(3)})` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2, .7, .2, 1)', composite: 'add' });
  }

  function paint() {
    if (!content) return;
    if (planted) plant();
    if (topic) hang();
  }

  // Styles are written only when they change: these run on every frame of the town.
  const written = new Map();
  function put(key, el, prop, value) {
    if (written.get(key) === value && el.isConnected) return;
    written.set(key, value);
    if (prop === 'className') el.className = value; else if (prop.startsWith('--')) el.style.setProperty(prop, value); else el.style[prop] = value;
  }
  const px = (x) => Math.round(x * 2) / 2 + 'px';

  function plant() {
    const w = app.clientWidth, z = stage.offsetHeight, floor = stage.offsetTop + z;
    const signs = [...$('chips').children].map((li, i) => {
      const [stem, sign] = li.children, p = PLACES[i];
      const at = measure((side) => town.anchorTile(p.tile, side)) || { x: w * p.x, middle: stage.offsetTop + z * p.y, half: 0 };
      return { stem, sign, at, i, tall: sign.offsetHeight, wide: sign.offsetWidth };
    });
    const row = (n) => signs[PLACES.findIndex((p) => p.row === n)];
    const place = (s, x, y, at, above) => {
      const { sign, stem, tall, i } = s, from = above ? y + tall - 2 : s.at.middle, to = above ? s.at.middle : y + 2;
      if (sign !== written.get('sign' + i)) { written.set('sign' + i, sign); for (const k of ['x', 'y', 'hang', 'end', 'cls', 'sx', 'sy', 'sh']) written.delete(k + i); }   // new signs
      put('x' + i, sign, 'left', px(x)); put('y' + i, sign, 'top', px(y));
      put('hang' + i, sign, '--hang', Math.round(at - x) + 'px');
      put('end' + i, sign, '--end', above ? '100%' : '0%');   // the sign unfolds from the end of its pole
      put('cls' + i, stem, 'className', above ? 'stem down' : 'stem');
      put('sx' + i, stem, 'left', px(at - 1.5)); put('sy' + i, stem, 'top', px(from)); put('sh' + i, stem, 'height', px(Math.max(0, to - from)));
    };
    const [a, b, c] = [row(0), row(1), row(2)];
    const fitX = (s, share) => clamp(s.at.x - s.wide * share, 16, Math.max(16, w - 16 - s.wide));
    const onSign = (s, x, at) => clamp(at, x + 14, x + s.wide - 14);
    if (a) { const x = fitX(a, .2); place(a, x, homeTitle.offsetTop + homeTitle.offsetHeight + 10, onSign(a, x, a.at.x), true); }
    const low = c ? floor - c.tall - 10 : floor;
    let edge = 0;                                 // right edge of the upper sign: the pole of the lower one passes beside it
    if (b) { const x = fitX(b, .85); edge = x + b.wide; place(b, x, low - b.tall - 10, onSign(b, x, b.at.x), false); }
    if (c) { const x = fitX(c, .6), at = clamp(edge + 9, c.at.x, c.at.x + c.at.half * .8); place(c, x, low, onSign(c, x, at), false); }
  }

  // Where the pole ends: [px inside .app, the thing it ends at]. That is the lowest board that hangs on it and can be seen.
  // While a step comes in, the pole stands to its first board before any is there, and the boards unroll down the pole.
  let entering = 0;                               // until then boards may still be on their way in
  function lowest(boards) {
    const seen = performance.now() < entering ? boards.filter((b) => +getComputedStyle(b).opacity > 0.5) : boards;
    return seen.length ? seen[seen.length - 1] : boards[0];
  }
  function poleEnd(x) {
    const top = app.getBoundingClientRect().top;
    if (step === 'home') {
      // The chat field; its upper edge may be gliding. The pole does not run through the words under a list: it stops at the board above them.
      const or = starts.hidden ? null : starts.querySelector('.or'), words = or && or.offsetWidth ? or.getBoundingClientRect() : null;
      if (words && x > words.left - 16 && x < words.right + 16) {
        const on = lowest([...starts.querySelectorAll('.btn, .title-home')].filter((b) => { const r = b.getBoundingClientRect(); return r.width && x > r.left && x < r.right; }));
        return [(on ? on.getBoundingClientRect().top : words.top - 12) - top + 4, on || or];
      }
      return [$('ask').querySelector('.pad').getBoundingClientRect().top - top + 4, $('ask')];
    }
    const on = lowest([...views.find((v) => !v.hidden).querySelectorAll(panel.classList.contains('answered') ? '.title, .said, .card, #honest' : '.title, .said, .choices .btn, .card, #honest')]
      .filter((b) => b.offsetHeight > 2));
    return [on ? on.getBoundingClientRect().top - top + 4 : 0, on];
  }

  function hang() {
    const at = tileOf(topic);
    if (!at) return;
    const w = townBox.clientWidth, x = clamp(at.x, 40, w - 40);
    if (step !== 'home' && pole.hidden) lean(x);
    const [end, on] = poleEnd(x), stands = end > at.front;
    if (!stands && !pole.hidden) motion.retract(pole, 'top', here());   // nothing below the tile to hold: it pulls back into its tile
    const next = Math.max(0, end - at.front);
    // It ends at another board now (one came in below, the lowest went): the pole is seen getting longer or shorter, on top of
    // what the town does to it meanwhile. The same board in another place (keyboard, the town gliding) takes the pole along at once.
    // After a step it waits until what stood on it has left (hold), so no leaving board hangs in the air.
    if (stands && !pole.hidden && !town.path(topic) && on !== held && long > 8 && next > 8 && Math.abs(next - long) > 8 && !reducedMotion)
      pole.animate([{ transform: `scaleY(${(long / next).toFixed(3)})` }, { transform: 'scaleY(1)' }],
        { duration: 180, delay: Math.max(0, hold - performance.now()), fill: 'backwards', easing: 'cubic-bezier(.3, 0, .3, 1)', composite: 'add' });
    held = on; long = next;
    pole.hidden = !stands;
    put('pole', pole, 'transform', `translate(${px(x - 1.5)},${px(at.front - 2)})`);
    put('long', pole, 'height', px(next));
    if (Math.abs(x - 16 - hung) > 4) { hung = x - 16; panel.style.setProperty('--hang', Math.round(hung) + 'px'); }   // only where the boards unroll from: not worth a new style on every frame

    if (step === 'card') { bubble.hidden = true; journey(w, next); return; }   // the card says the topic
    const fresh = bubble.hidden;
    bubble.hidden = false;
    if (fresh || size.key !== topic + app.className) size = { w: bubble.offsetWidth, h: bubble.offsetHeight, key: topic + app.className };
    const left = clamp(x - size.w / 2, 10, Math.max(10, w - size.w - 10));
    put('tail', bubble, '--tail', Math.round(clamp(x - left, 28, size.w - 28)) + 'px');
    const y = Math.max(stage.offsetTop + 2, at.top - size.h - 22);
    put('bubble', bubble, 'transform', `translate(${px(left)},${px(y)})`);
    journey(w, next);
  }

  // The town plays a movement worked out ahead: pole and bubble get the same way at the same times, so all three stay together.
  let trips = [], tripKey = '';
  function journey(w, height) {
    const path = town.path(topic), list = path ? path.list : [];
    const key = list.length ? [topic, list[list.length - 1].t, step, bubble.hidden, size.w, size.h, pad, height].join() : '';
    if (key === tripKey) return;
    tripKey = key;
    const old = trips;
    trips = [];
    if (key) {
      const t0 = list[0].t, all = list[list.length - 1].t + path.beat - t0, poles = [], bubbles = [];
      const ends = list.map(({ t }) => (t - t0) / all).concat(1);
      list.forEach(({ front, top, zoom }, i) => {
        const at = spread(front, top, zoom), x = clamp(at.x, 40, w - 40), left = clamp(x - size.w / 2, 10, Math.max(10, w - size.w - 10));
        for (const offset of [ends[i], ends[i + 1]]) {   // like the pictures: each place holds until the next
          poles.push({ offset, transform: `translate(${x - 1.5}px,${at.front - 2}px)` });
          bubbles.push({ offset, transform: `translate(${left}px,${Math.max(stage.offsetTop + 2, at.top - size.h - 22)}px)` });
        }
      });
      for (const [el, frames] of [[pole, poles], [bubble, bubbles]]) {
        if (el.hidden) continue;
        const a = el.animate(frames, { duration: all, fill: 'both' });
        a.startTime = t0;
        trips.push(a);
      }
    }
    old.forEach((a) => a.cancel());
  }
  let hung = -99, long = 0, held = null;          // long: the length of the pole in px; held: what it ends at
  let hold = 0;                                   // until then the things of the step before are leaving

  // Boards hang on the side where the pole stands. If that changes while they are on the screen, they move over.
  function lean(x) {
    const right = x >= townBox.clientWidth / 2 - 12;
    if (right === panel.classList.contains('right')) return;
    const shown = views.find((v) => !v.hidden);
    motion.glide(shown.dataset.view === 'home' ? [] : [...shown.children].flatMap((el) => (el.matches('.choices') ? [...el.children] : [el])), () => panel.classList.toggle('right', right));
  }

  // For ms from now the pole is drawn on every frame, also while the town stands still: it follows the boards coming in.
  // wait: ms in which the step before leaves.
  let until = 0, loop = 0;
  function follow(ms, wait = 0) {
    if (reducedMotion) return;                    // boards only fade in then, and the pole stands at the lowest from the start
    until = entering = performance.now() + ms;
    hold = performance.now() + wait;
    if (loop) return;
    loop = requestAnimationFrame(function tick() {
      paint();
      loop = performance.now() < until ? requestAnimationFrame(tick) : 0;
    });
  }

  new ResizeObserver(() => arrange()).observe(panel);
  new ResizeObserver(() => arrange()).observe(app);
  document.fonts?.ready.then(() => { size = {}; arrange(); });

  return {
    point, arrange, paint, putAway, follow,
    refit() { pad = '0,0'; arrange(); },          // the town has just arrived and knows no padding yet
    spot: (i) => whereIs((side) => town.anchorTile(PLACES[i].tile, side)),   // the tile under the i-th start sign
    // Boards of a new step hang on the side where the pole stands.
    side() { const at = topic && tileOf(topic); if (at) panel.classList.toggle('right', clamp(at.x, 40, townBox.clientWidth - 40) >= townBox.clientWidth / 2 - 12); else panel.classList.remove('right'); },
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
  $('ask').classList.toggle('kept', ready && $('send').classList.contains('ready'));   // ready before: it stays blue while other words are typed for the visitor
  $('send').classList.toggle('ready', ready);
  if (!text) live.restart();
  live.update(text);
  if (!text || content.starters.some((s) => s.text.startsWith(text))) react(null, 'match');
  say(quietNotice());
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
  say(quietNotice());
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
let startsLeft = false;    // what stood there has already left as copies (a starter was tapped, a step was left)
let startsFresh = false;   // title and signs were just drawn anew; signs.arrange() gives them their layout

// Title and signs of the start screen, or the list of endings, leave as copies. but: the sign that was tapped goes its own way.
// moved: the same signs come back at once in the other layout, so they go back into their poles instead of dropping.
// quick: another list comes to the same place.
function leaveStarts(but = null, moved = false, quick = false) {
  startsLeft = true;
  if (starts.hidden) return 0;
  const others = [...$('chips').querySelectorAll('.btn')].filter((b) => b !== but);
  if (!app.classList.contains('planted')) return motion.fold([$('other'), homeTitle, ...others], quick) + motion.fade([starts.querySelector('.or')]);
  // moved: the window has just changed (keyboard) and the town with it; a copy of a pole would stand where its tile no longer is.
  if (!moved) $('chips').querySelectorAll('.stem').forEach((stem, i) => motion.retract(stem, stem.classList.contains('down') ? 'bottom' : 'top', signs.spot(i)));
  const back = (sign) => motion.tuck(sign, `${sign.style.getPropertyValue('--hang')} ${sign.style.getPropertyValue('--end')}`);
  return motion.fade([homeTitle]) + (moved ? others.map(back).length : motion.fall(others));
}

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
    if (!startsLeft) app.style.setProperty('--wait', leaveStarts(null, false, mode !== 'none') ? LEAVE_S + 's' : '0s');
    startsShown = key;
    startsFresh = true;
    starts.hidden = mode === 'none';
    starts.dataset.mode = mode;
    if (mode === 'starters') drawStarters();
    if (mode === 'endings') drawEndings(begun);
  }
  startsLeft = false;
  // The grey example may take a second line: the capsule glides to that height like to any other.
  motion.resize($('ask'), () => drawHint(mode === 'endings' ? null : content && starterOf(text)));
  grow();
}

// The field is one line high and grows upwards with its text, up to three lines; then it scrolls.
const MAX_LINES = 3;
let writing = false;   // words are being put into the field for the visitor
function grow() {
  if (writing || $('ask').classList.contains('types')) return;   // meanwhile the typing sets the height
  const at = field.scrollTop, set = (n) => $('ask').style.setProperty('--lines', n);
  motion.resize($('ask'), () => {
    set(1);
    const lines = Math.min(MAX_LINES, Math.round(field.scrollHeight / parseFloat(getComputedStyle(field).lineHeight)));
    set(Math.max(1, lines));
  });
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

// The tapped sign slides into the chat field, where its words are typed. The poles pull back into their tiles, the other
// signs drop away, and the endings unroll behind the sliding sign, a moment later.
function start(starter, sign) {
  leaveStarts(sign, false, true);
  motion.slip(sign, $('ask'), dip);               // after the others: it passes over the signs that drop
  app.style.setProperty('--wait', '.08s');
  begun = starter;
  live.restart();
  write(starter.text + ' ');
}

// Puts words into the field for the visitor; they are seen being typed.
function write(text) {
  const before = field.value;
  field.value = text;
  writing = true;                                 // the field keeps its height until the typing reaches a new line
  typed();
  writing = false;
  motion.type(field, before, text, () => { grow(); if ($('send').classList.contains('ready')) motion.bounce($('send').firstElementChild, 'scale(1.18)'); }, soften);
}
// The more is written, the more the town around goes out of focus; erasing brings it back.
const soften = (text) => town.typed(1 - Math.exp(-cleanText(text).length / SOFT_CHARS));
const dip = () => motion.bounce($('ask'), 'scale(1.02, .96)');   // no flatter: the send button in it stays 44 px high

// The endings are tapped; typing one's own works too.
function drawEndings(starter) {
  chips(T.endings, starter.endings.map((e) => button(e.text, (tap) => {
    const text = `${starter.text} ${e.text}`;
    if (field.value === text) return;
    dip();                                        // the board stays; its words are typed into the field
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
const KB_CLOSE_MS = 700;                         // longest time a keyboard takes to close
let closing = 0;

function fit() {
  if (vv && Math.abs(vv.scale - 1) > 0.01) return;  // pinch zoom, not the keyboard
  let height = vv ? vv.height : innerHeight, top = vv ? Math.max(0, vv.offsetTop) : 0;
  const full = fullHeights[innerWidth] = Math.max(fullHeights[innerWidth] || 0, height, vv ? 0 : innerHeight);
  const writing = document.activeElement === field;
  // After the field lost focus the keyboard is still closing: the layout waits for the height to come back, so it changes once.
  let kb = height < full - KEYBOARD_PX && (writing || (app.classList.contains('kb') && performance.now() < closing));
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
field.addEventListener('blur', () => {
  closing = performance.now() + KB_CLOSE_MS;
  setTimeout(() => { scrollTo(0, 0); syncStarts(); fit(); }, 50);
  setTimeout(fit, KB_CLOSE_MS + 20);              // a keyboard that stays (another field, a hardware one) does not hold the layout
});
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
