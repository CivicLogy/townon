// Springy answers to what the visitor does. Only transform and opacity move.
// The screen itself always changes at once; what leaves it is shown by copies ("ghosts") that nobody can tap,
// and what stays is seen gliding over to its new place, so a motion never blocks typing or the next tap.

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// The spring of the rising tile (RISE in town.js), so that signs, buttons and town feel like one material:
// speed 13/s, damping 0.45, which overshoots by a fifth and is still after SETTLE.
const SPEED = 13, DAMPING = 0.45, SETTLE = 800;  // SETTLE in ms; --settle in app.css
const STEPS = 48;
const POINTS = Array.from({ length: STEPS + 1 }, (_, i) => {
  if (i === STEPS) return 1;
  const t = i / STEPS * SETTLE / 1000, d = Math.sqrt(1 - DAMPING * DAMPING), w = SPEED * d;
  return +(1 - Math.exp(-DAMPING * SPEED * t) * (Math.cos(w * t) + DAMPING / d * Math.sin(w * t))).toFixed(4);
});
const SPRING = CSS.supports('transition-timing-function', 'linear(0, 1)') ? `linear(${POINTS.join(',')})` : 'cubic-bezier(.2, 1.9, .4, 1)';
const FALL = 'cubic-bezier(.5, 0, .9, .6)';
const AWAY = 'cubic-bezier(.5, 0, .8, .4)';      // what leaves starts slowly and is gone quickly
const REST = 'cubic-bezier(.2, .7, .2, 1)';      // what only moves over comes to rest without overshoot
document.documentElement.style.setProperty('--spring', SPRING);
// The same spring where what it moves has to stop at its aim: a pole reaches its sign, goes no further and does not swing back off it.
const STOP = POINTS.findIndex((p) => p >= 1);
document.documentElement.style.setProperty('--spring-stop', SPRING.startsWith('linear') ? `linear(${POINTS.map((p, i) => (i >= STOP ? 1 : p)).join(',')})` : 'cubic-bezier(.2, .8, .3, 1)');

// iOS shows :active only when the page listens for touches.
document.addEventListener('touchstart', () => {}, { passive: true });

const LIFT = [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-14px)', opacity: 0 }];
const SLIP = 280;                                // ms until a chosen board is behind the chat field: it has passed before the list above the field unrolls
const GLIDE = 220;                               // ms in which something that stays moves over to its new place
const ERASE = 16, KEY = 34;                      // ms per erased letter and per key

// What a copy takes along of the look it has now. Many rules reach an element through the step, the list or the
// state of the app it stands in; the copy stands elsewhere, and the app may change while it leaves.
const LOOK = ['display', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color', 'background-color', 'text-align', 'white-space', 'text-wrap',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'box-shadow', 'flex-direction', 'align-items', 'justify-content', 'justify-items', 'row-gap', 'column-gap',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'];
const INNER = [...LOOK, 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'align-self'];
const UNPRESSED = LOOK.filter((k) => k !== 'background-color');
const paint = (to, from, keys) => { for (const k of keys) to.style.setProperty(k, from.getPropertyValue(k)); };
const CLIPS = CSS.supports('overflow', 'clip');

// What stands in the field after each key: [words, ms until the next key].
const LEADS = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'];
function keys(from, to) {
  let same = 0;
  while (same < from.length && from[same] === to[same]) same++;
  const out = [];
  for (let n = from.length; n >= same; n--) out.push([from.slice(0, n), ERASE]);
  out[out.length - 1][1] = 130;                  // a breath before writing
  for (let n = same; n < to.length; n++) {
    const before = to.slice(0, n), c = to.charCodeAt(n) - 0xac00;
    if (c >= 0 && c < 11172) {
      out.push([before + LEADS[Math.floor(c / 588)], KEY]);
      if (c % 28) out.push([before + String.fromCharCode(0xac00 + c - c % 28), KEY]);
    }
    out.push([before + to[n], KEY]);
  }
  return out;
}

// above(bar): what stands over a chat field and moves when the field changes its height.
export function createMotion(app, { above = () => [] } = {}) {
  const [back, front] = ['ghosts', 'ghosts front'].map((name) => {
    const layer = document.createElement('div');
    layer.className = name;
    layer.setAttribute('aria-hidden', 'true');
    layer.inert = true;
    app.append(layer);
    return layer;
  });
  const typing = new Map();                      // field -> its typing: { end, cut, shown }
  const running = new Map();                     // element -> its small bounce
  const growing = new Map();                     // element -> { class: how many glides of a chat field need it just now }

  const box = (el) => {
    const r = el.getBoundingClientRect(), a = app.getBoundingClientRect();
    return { x: r.left - a.left, y: r.top - a.top, w: r.width, h: r.height };
  };

  // A copy at the place and in the state where the element is seen now. Nothing: there is nothing to see of it.
  function ghost(el, layer = front) {
    if (reduced || !el || el.offsetWidth < 2 || el.offsetHeight < 1) return null;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || +style.opacity < 0.05) return null;
    // The size of the layout to a fraction of a pixel: with a rounded width the words of the copy would break elsewhere.
    const at = box(el), w = parseFloat(style.width) || el.offsetWidth, h = parseFloat(style.height) || el.offsetHeight;
    const g = document.createElement('div'), copy = el.cloneNode(true);
    const parts = [...el.querySelectorAll('*')], copies = [...copy.querySelectorAll('*')];
    paint(copy, style, el.matches(':active') ? UNPRESSED : LOOK);   // the colour of the press stays with the finger
    parts.forEach((part, i) => {
      if (!(part instanceof HTMLElement)) return;
      if (part.offsetWidth < 2 || part.offsetHeight < 2) { copies[i].remove(); return; }   // hidden, or only there to be read aloud
      const look = getComputedStyle(part);
      paint(copies[i], look, INNER);
      // A part caught in its own motion (the bubble popping up, the pole growing) is copied as it is seen, not as it would end.
      if (look.transform !== 'none') { copies[i].style.transform = look.transform; copies[i].style.transformOrigin = look.transformOrigin; }
      if (+look.opacity < 1) copies[i].style.opacity = look.opacity;
    });
    // Nothing in a copy can be tapped, focused or found by its id.
    [copy, ...copies].forEach((e) => { e.removeAttribute('id'); e.removeAttribute('for'); if (e.tagName === 'BUTTON') e.tabIndex = -1; });
    // Words that stand in for an empty field (data-empty in app.css) are copied only if they are shown now.
    [el, ...parts].forEach((e, i) => { if (e.dataset && 'empty' in e.dataset && getComputedStyle(e, '::before').content === 'none') [copy, ...copies][i].removeAttribute('data-empty'); });
    const s = copy.style, kx = at.w / w, ky = at.h / h;
    s.position = 'static'; s.margin = '0'; s.maxWidth = 'none'; s.minWidth = '0'; s.minHeight = '0'; s.width = w + 'px'; s.height = h + 'px';
    // Caught in the middle of its own motion (still coming in, or pressed): the copy goes on from that size.
    s.transformOrigin = '0 0';
    s.transform = Math.abs(kx - 1) > 0.01 || Math.abs(ky - 1) > 0.01 ? `scale(${kx},${ky})` : 'none';
    if (+style.opacity < 1) s.opacity = style.opacity;
    g.className = 'ghost';
    g.style.cssText = `left:${at.x}px;top:${at.y}px;width:${at.w}px;height:${at.h}px`;
    g.append(copy);
    layer.append(g);
    return Object.assign(g, { at });
  }
  const leave = (g, frames, options) => {
    if (!g) return 0;
    g.animate(frames, { fill: 'both', ...options }).finished.then(() => g.remove(), () => g.remove());
    return 1;
  };
  const count = (list) => list.reduce((n, x) => n + x, 0);
  // A copy of something that stands on a tile (pole, bubble) goes along with its tile while the town moves or the
  // layout above it changes. spot(): where the tile is now, { x, y } in px, or nothing.
  function ride(g, spot) {
    const from = g && spot && spot();
    if (!from) return;
    (function frame() {
      if (!g.isConnected) return;
      const now = spot();
      if (now) g.style.translate = `${(now.x - from.x).toFixed(1)}px ${(now.y - from.y).toFixed(1)}px`;
      requestAnimationFrame(frame);
    })();
  }

  // The capsule of a chat field changes its height with what change() does. The layout follows at once; the upper
  // edge of the capsule, the words in it and what stands above are seen gliding after it. Several of these add up.
  function resize(bar, change) {
    const top = bar.offsetWidth ? bar.getBoundingClientRect().top : 0;
    change();
    const d = bar.offsetWidth ? top - bar.getBoundingClientRect().top : 0;   // > 0: grown upwards by d px
    if (reduced || Math.abs(d) < 1) return;
    // Growing, the words start below their place and look out of the capsule at its lower edge. There the capsule cuts
    // them off (.grows in app.css), or the panel would scroll to the line being written. Where it cannot, it grows at once.
    if (d > 0 && !CLIPS) return;
    const how = { duration: GLIDE, easing: REST, composite: 'add' };
    const pad = bar.querySelector('.pad')?.animate([{ top: d + 'px' }, { top: '0px' }], how);
    const moved = [...bar.children].filter((el) => !el.matches('.pad, .send')).concat(above(bar));
    for (const el of moved) if (el && el.offsetWidth) el.animate([{ transform: `translateY(${d}px)` }, { transform: 'none' }], how);
    // Meanwhile a class says which way it goes: growing, the capsule cuts its words off; shrinking, its old upper edge
    // looks out above the box that scrolls around it, which makes room for it (.roomy in app.css).
    const during = (el, name) => {
      if (!el || !pad) return;
      const key = name + (el === bar ? '' : ' of ' + bar.id);
      const map = growing.get(el) || growing.set(el, {}).get(el);
      map[key] = (map[key] || 0) + 1;
      el.classList.add(name);
      const done = () => { if (!--map[key]) el.classList.remove(name); };
      pad.finished.then(done, done);
    };
    if (d > 0) during(bar, 'grows'); else during(bar.closest('.panel'), 'roomy');
  }

  return {
    // Slow phones: springs in a form that the phone can run by itself, without the page drawing each picture.
    calm() {
      document.documentElement.style.setProperty('--spring', 'cubic-bezier(.2, 1.5, .4, 1)');
      document.documentElement.style.setProperty('--spring-stop', 'cubic-bezier(.2, .8, .3, 1)');
    },
    ghost: (el) => ghost(el),
    resize,
    // The capsule of one step is that of the next to the eye: its upper edge glides over from where it was (top, px in the window).
    carry(bar, top) {
      const d = top - bar.getBoundingClientRect().top;
      if (reduced || !bar.offsetWidth || Math.abs(d) < 1 || Math.abs(d) > 110) return;
      bar.querySelector('.pad')?.animate([{ top: d + 'px' }, { top: '0px' }], { duration: GLIDE, easing: REST, composite: 'add' });
    },
    // Boards that were not chosen drop off their poles: a short drop, and they are gone before they reach what lies below
    // (the chat field, the next list). The lowest goes first, so each falls into free room and none slides over the words of another.
    fall(els) {
      const list = els.map((el) => ghost(el, back)).filter(Boolean);
      const turn = [...list].sort((a, b) => b.at.y - a.at.y);
      return count(list.map((g, i) => leave(g, [
        { transform: 'none', opacity: 1 },
        { transform: `translateY(-5px) rotate(${i % 2 ? -2 : 2}deg)`, offset: 0.18, easing: FALL },
        { opacity: 1, offset: 0.35 },
        { opacity: 0, offset: 0.85 },
        { transform: `translateY(100px) rotate(${i % 2 ? -9 : 8}deg)`, opacity: 0 },
      ], { duration: 300, delay: turn.indexOf(g) * 30 })));
    },
    // Folds up towards its upper edge, the last one first. All are gone within LEAVE_S (app.js), however many they are,
    // because the next things come in then. quick: something else comes to the very same place, so they go together.
    fold(els, quick = false) {
      const list = els.map((el) => ghost(el)).filter(Boolean), each = quick ? 0 : Math.min(20, 40 / Math.max(1, list.length - 1));
      return count(list.map((g, i) => {
        g.style.transformOrigin = '50% 0';
        // Solid while it can be read (the pole behind a folding board does not show through it); it has faded before
        // its words are crushed flat.
        return leave(g, [{ transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.3 }, { opacity: 0, offset: 0.72 }, { transform: 'translateY(-18px) scaleY(0)', opacity: 0 }],
          { duration: 120, delay: (list.length - 1 - i) * each, easing: AWAY });
      }));
    },
    // Words without a board, and the capsule where a button takes its place: they only fade.
    fade(els) {
      return count(els.map((el) => leave(ghost(el), [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-5px)', opacity: 0 }], { duration: 150, easing: 'ease-out' })));
    },
    // A pole pulls back into the tile it stands on. tile: the end of the pole where the tile is; spot: see ride().
    // Quickly, and it fades on the way. It lies under the other copies.
    retract(el, tile = 'top', spot = null) {
      const g = ghost(el, back);
      if (g) { g.style.transformOrigin = `50% ${tile === 'top' ? 0 : 100}%`; back.prepend(g); ride(g, spot); }
      return leave(g, [{ transform: 'none', opacity: 1 }, { transform: 'scaleY(0)', opacity: 0 }], { duration: 100, easing: 'cubic-bezier(.4, 0, .8, .8)' });
    },
    // A sign goes back into the end of its pole (origin: that point inside the sign).
    tuck(el, origin) {
      const g = ghost(el, back);
      if (g) g.style.transformOrigin = origin;
      return leave(g, [{ transform: 'none', opacity: 1 }, { transform: 'scale(.8, .3)', opacity: 0 }], { duration: 150, easing: AWAY });
    },
    // Shrinks into one point, e.g. the bubble into its tail. spot: see ride().
    shrink(el, origin, spot = null) {
      const g = ghost(el);
      if (!g) return;
      g.style.transformOrigin = origin;
      ride(g, spot);
      leave(g, [{ transform: 'none', opacity: 1 }, { transform: 'scale(1.06)', opacity: 1, offset: 0.3 }, { transform: 'scale(0)', opacity: 0.6 }],
        { duration: 170, easing: 'ease-in' });
    },
    // The words of a field were sent: they lift off and are gone. A textarea cannot be copied with its words, so they are written anew.
    sent(el, text) {
      if (reduced || !text || el.offsetWidth < 2) return 0;
      const at = box(el), bar = el.closest('.ask'), g = document.createElement('div'), p = document.createElement('p');
      const style = getComputedStyle(el), line = parseFloat(style.lineHeight) || 0, above = parseFloat(style.paddingTop) || 0;
      const { x, y, w } = at, room = bar ? box(bar).y + box(bar).h - y : at.h;
      // No more than the capsule shows (it may be growing just now), and whole lines only: no line cut through its letters.
      const h = room >= at.h ? at.h : line ? Math.min(at.h, above + Math.max(1, Math.floor((room - above) / line)) * line) : room;
      p.textContent = text;
      paint(p, style, [...LOOK, 'word-break']);
      p.style.margin = '0'; p.style.height = '100%'; p.style.overflow = 'hidden'; p.style.whiteSpace = 'pre-wrap';
      g.className = 'ghost';
      g.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
      g.append(p);
      front.append(g);
      return leave(g, LIFT, { duration: 190, easing: 'ease-out' });
    },
    // The same for a copy of sent words that nothing on the screen takes in.
    lift(g) { leave(g, LIFT, { duration: 190, easing: 'ease-out' }); },
    // The layout changes at once with change(); what stays on the screen is seen moving over to its new place.
    glide(els, change) {
      const list = reduced ? [] : els.filter((el) => el && el.offsetWidth), was = list.map((el) => el.getBoundingClientRect());
      change();
      list.forEach((el, i) => {
        const now = el.getBoundingClientRect(), dx = was[i].left - now.left, dy = was[i].top - now.top;
        if (now.width && Math.abs(dx) + Math.abs(dy) >= 1) el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: GLIDE, easing: REST, composite: 'add' });
      });
    },
    // Slides down behind an element that lies above it (the chat field) and is gone once it is covered.
    // The aim is read again on every frame: the keyboard may push it up meanwhile.
    slip(el, target, landed) {
      const g = ghost(el, back);
      if (!g) { landed?.(); return; }
      const start = performance.now(), { x, y, w, h } = g.at;
      (function frame(now) {
        if (!g.isConnected) return;
        const t = Math.max(0, Math.min(1, (now - start) / SLIP)), to = box(target);
        if (t === 1 || !to.w) { g.remove(); landed?.(); return; }
        const k = t * t * (3 - 2 * t), size = 1 - 0.2 * k;                       // a little smaller, so that no corner looks out
        const dx = Math.min(Math.max(x, to.x + 22), to.x + to.w - w * 0.8 - 22) - x - w * 0.1, dy = to.y + to.h / 2 - y - h / 2;
        g.style.transform = `translate(${dx * k}px,${dy * k}px) scale(${size})`;
        requestAnimationFrame(frame);
      })(start);
    },
    // Shows how the words of a field are erased back to what stays and the new ones are typed, syllable by syllable
    // as on a Korean keyboard. The field itself has its new words from the start; a layer above plays the typing.
    // A typing that is cut by the next one goes on from the letters that stand there at that moment.
    type(el, from, to, done, each) {
      const old = typing.get(el);
      if (old) { from = old.shown(); old.cut(); }
      if (reduced || from === to || !el.offsetWidth) { each?.(to); done?.(); return; }
      const layer = document.createElement('p'), text = document.createElement('span'), bar = el.closest('.ask');
      layer.className = `${el.className} typing`;
      layer.setAttribute('aria-hidden', 'true');
      layer.append(text);
      // Its place in the layout, not where it is seen now: field and capsule may be gliding or bouncing.
      const style = getComputedStyle(el), line = parseFloat(style.lineHeight);
      let left = 0, top = 0;
      for (let e = el; e && e !== bar; e = e.offsetParent) { left += e.offsetLeft; top += e.offsetTop; }
      layer.style.cssText = `left:${left}px;top:${top}px;width:${parseFloat(style.width) || el.offsetWidth}px`;
      bar.append(layer);
      bar.classList.add('types');
      const frames = keys(from, to), pace = Math.min(1, 1100 / frames.reduce((n, f) => n + f[1], 0));
      let timer = 0, i = 0, lines = +bar.style.getPropertyValue('--lines') || 1;
      const stop = (whole) => {
        clearTimeout(timer); layer.remove(); bar.classList.remove('types'); typing.delete(el);
        if (whole) { each?.(to); done?.(); }
      };
      typing.set(el, { end: () => stop(true), cut: () => stop(false), shown: () => text.textContent });
      (function next() {
        if (i === frames.length) { stop(true); return; }
        text.textContent = frames[i][0];
        each?.(frames[i][0]);
        const n = Math.max(1, Math.round(layer.clientHeight / line));           // the field grows with the typing
        if (n !== lines) { lines = n; resize(bar, () => bar.style.setProperty('--lines', n)); }
        layer.scrollTop = layer.scrollHeight;
        timer = setTimeout(next, frames[i++][1] * pace);
      })();
    },
    // Ends the typing at once; the words are there.
    typed(el) { typing.get(el)?.end(); },
    // Flies into an element and is swallowed: it shrinks on the way, so that its words never lie over the words there.
    // It gathers itself first, while the boards that were not chosen drop out of its way. Nothing there to fly into: it lifts off.
    feed(g, target, landed) {
      if (!g) { landed?.(); return; }
      if (!target.offsetWidth) { leave(g, LIFT, { duration: 190, easing: 'ease-out' }); landed?.(); return; }
      const to = box(target), dx = to.x + to.w / 2 - g.at.x - g.at.w / 2, dy = to.y + to.h - 6 - g.at.y - g.at.h / 2;
      const a = g.animate([
        { transform: 'none', opacity: 1 },
        { transform: 'translateY(6px) scale(1.02, .94)', offset: 0.3, easing: 'cubic-bezier(.5, 0, .7, .5)' },
        { opacity: 1, offset: 0.8 },
        { transform: `translate(${dx}px,${dy}px) scale(.12)`, opacity: 0 },
      ], { duration: 400, fill: 'forwards' });
      const done = () => { g.remove(); landed?.(); };
      a.onfinish = done; a.oncancel = () => g.remove();
    },
    // A small bounce that starts from wherever the last one is now.
    bounce(el, transform) {
      if (reduced || !el || !el.offsetWidth) return;
      const old = running.get(el);
      const now = old && old.playState === 'running' ? getComputedStyle(el).transform : 'none';
      old?.cancel();
      running.set(el, el.animate([{ transform: now }, { transform, offset: 0.07, easing: SPRING }, { transform: 'none' }], SETTLE + 60));
    },
  };
}
