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

export function createMotion(app) {
  const [back, front] = ['ghosts', 'ghosts front'].map((name) => {
    const layer = document.createElement('div');
    layer.className = name;
    layer.setAttribute('aria-hidden', 'true');
    app.append(layer);
    return layer;
  });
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
    // Flies to an element until its words lie on the first line there, then dissolves.
    // The aim is read again on every frame: the keyboard may push it up meanwhile.
    fly(g, target, landed) {
      if (!g) { landed?.(); return; }
      const start = performance.now(), { x, y } = g.at, OVER = 5;   // px past the aim: more, and the words would lie beside those they become
      const own = getComputedStyle(g.firstElementChild), goal = getComputedStyle(target), px = parseFloat;
      const inX = px(goal.paddingLeft) - px(own.paddingLeft), inY = px(goal.paddingTop) + px(goal.lineHeight) / 2 - g.at.h / 2;
      let hit = false;
      (function frame(now) {
        const t = Math.max(0, Math.min(1, (now - start) / SETTLE));
        if (!g.isConnected) return;
        if (!target.offsetWidth) { g.remove(); return; }
        const to = box(target), k = at(t);
        const lift = Math.sin(Math.PI * Math.min(1, t / 0.22)) * 14;
        const dx = to.x + inX - x, dy = to.y + inY - y;
        const far = k > 1 ? 1 + Math.min(k - 1, OVER / Math.max(1, Math.hypot(dx, dy))) : k;
        g.style.transform = `translate(${dx * far}px,${dy * far - lift}px)`;
        g.style.opacity = Math.min(1, (0.36 - t) / 0.14);
        if (!hit && t > 0.22) { hit = true; g.classList.add('landed'); landed?.(); }
        if (t < 0.36) requestAnimationFrame(frame); else g.remove();
      })(start);
    },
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
