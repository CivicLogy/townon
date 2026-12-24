// Springy answers to what the visitor does. Only transform and opacity move.
// The screen itself always changes at once; what leaves it is shown by copies ("ghosts") that nobody can tap,
// so a motion never blocks typing or the next tap.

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
const at = (t) => { const x = Math.min(1, t) * STEPS, i = Math.floor(x); return POINTS[i] + ((POINTS[i + 1] ?? 1) - POINTS[i]) * (x - i); };
const SPRING = CSS.supports('transition-timing-function', 'linear(0, 1)') ? `linear(${POINTS.join(',')})` : 'cubic-bezier(.2, 1.9, .4, 1)';
const FALL = 'cubic-bezier(.5, 0, .9, .6)';
document.documentElement.style.setProperty('--spring', SPRING);

// iOS shows :active only when the page listens for touches.
document.addEventListener('touchstart', () => {}, { passive: true });

const SLIP = 380;                                // ms until a chosen board is behind the chat field
const ERASE = 16, KEY = 34;                      // ms per erased letter and per key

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

export function createMotion(app) {
  const [back, front] = ['ghosts', 'ghosts front'].map((name) => {
    const layer = document.createElement('div');
    layer.className = name;
    layer.setAttribute('aria-hidden', 'true');
    app.append(layer);
    return layer;
  });
  const typing = new Map();                      // field -> ends its typing at once
  const running = new Map();                     // element -> its small bounce

  const box = (el) => {
    const r = el.getBoundingClientRect(), a = app.getBoundingClientRect();
    return { x: r.left - a.left, y: r.top - a.top, w: r.width, h: r.height };
  };

  // A copy at the place where the element is seen now.
  function ghost(el, layer = front) {
    if (reduced || !el || el.offsetWidth < 2) return null;
    const { x, y, w, h } = box(el), g = document.createElement('div'), copy = el.cloneNode(true);
    // Nothing in a copy can be tapped, focused or found by its id.
    copy.removeAttribute('id');
    copy.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id'));
    const plain = (b) => { const d = document.createElement('div'); d.className = b.className; d.append(...b.childNodes); return d; };
    copy.querySelectorAll('button').forEach((b) => b.replaceWith(plain(b)));
    g.className = 'ghost';
    g.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    g.append(copy.matches('button') ? plain(copy) : copy);
    layer.append(g);
    return Object.assign(g, { at: { x, y, w, h } });
  }
  const leave = (g, frames, options) => {
    if (!g) return;
    g.animate(frames, { fill: 'both', ...options }).finished.then(() => g.remove(), () => g.remove());
  };

  return {
    ghost: (el) => ghost(el),
    // Boards that were not chosen drop off their poles.
    fall(els) {
      els.map((el) => ghost(el, back)).forEach((g, i) => leave(g, [
        { transform: 'none', opacity: 1 },
        { transform: `translateY(-7px) rotate(${i % 2 ? -2 : 2}deg)`, opacity: 1, offset: 0.2, easing: FALL },
        { transform: `translateY(${app.clientHeight * 0.45}px) rotate(${i % 2 ? -13 : 11}deg)`, opacity: 0 },
      ], { duration: 460, delay: i * 45 }));
    },
    // Folds up towards its upper edge, the last one first.
    fold(els) {
      const list = els.map((el) => ghost(el));
      list.forEach((g, i) => {
        if (g) g.style.transformOrigin = '50% 0';
        leave(g, [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-18px) scaleY(0)', opacity: 0.4 }],
          { duration: 170, delay: (list.length - 1 - i) * 40, easing: 'cubic-bezier(.5, 0, .8, .4)' });
      });
    },
    // Shrinks into one point, e.g. the bubble into its tail.
    shrink(el, origin) {
      const g = ghost(el);
      if (!g) return;
      g.style.transformOrigin = origin;
      leave(g, [{ transform: 'none', opacity: 1 }, { transform: 'scale(1.06)', opacity: 1, offset: 0.3 }, { transform: 'scale(0)', opacity: 0.6 }],
        { duration: 170, easing: 'ease-in' });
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
    type(el, from, to, done, each) {
      typing.get(el)?.();
      if (reduced || from === to || !el.offsetWidth) { each?.(to); done?.(); return; }
      const layer = document.createElement('p'), text = document.createElement('span'), bar = el.closest('.ask');
      layer.className = `${el.className} typing`;
      layer.setAttribute('aria-hidden', 'true');
      layer.append(text);
      const a = el.getBoundingClientRect(), b = bar.getBoundingClientRect();
      layer.style.cssText = `left:${a.left - b.left}px;top:${a.top - b.top}px;width:${a.width}px`;
      const line = parseFloat(getComputedStyle(el).lineHeight);
      bar.append(layer);
      bar.classList.add('types');
      const frames = keys(from, to), pace = Math.min(1, 1100 / frames.reduce((n, f) => n + f[1], 0));
      let timer = 0, i = 0;
      const end = () => { clearTimeout(timer); each?.(to); layer.remove(); bar.classList.remove('types'); typing.delete(el); done?.(); };
      typing.set(el, end);
      (function next() {
        if (i === frames.length) { end(); return; }
        text.textContent = frames[i][0];
        each?.(frames[i][0]);
        bar.style.setProperty('--lines', Math.max(1, Math.round(layer.clientHeight / line)));   // the field grows with the typing
        layer.scrollTop = layer.scrollHeight;
        timer = setTimeout(next, frames[i++][1] * pace);
      })();
    },
    // Ends the typing at once; the words are there.
    typed(el) { typing.get(el)?.(); },
    // Flies into an element and is swallowed: it shrinks on the way, so that its words never lie over the words there.
    feed(g, target, landed) {
      if (!g || !target.offsetWidth) { g?.remove(); landed?.(); return; }
      const to = box(target), dx = to.x + to.w / 2 - g.at.x - g.at.w / 2, dy = to.y + to.h - 6 - g.at.y - g.at.h / 2;
      const a = g.animate([
        { transform: 'none', opacity: 1 },
        { transform: 'translateY(8px) scale(1.05, .92)', opacity: 1, offset: 0.22, easing: 'cubic-bezier(.5, 0, .7, .5)' },
        { transform: `translate(${dx}px,${dy}px) scale(.12)`, opacity: 1 },
      ], { duration: 340, fill: 'forwards' });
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
