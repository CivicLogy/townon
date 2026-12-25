// Miniature town on a turntable.
//
// createTown(container, options) -> Promise of { react, typed, land, bloom, reset, anchor, anchorTile, setPadding, dispose }
//   options: assetBase (folder with town/), reducedMotion, bubble (false: the page draws its own),
//            padding { top, right, bottom, left } in px that other things cover, onFrame() after each drawn frame,
//            calm (true: start with the movement worked out ahead, see createReel; otherwise the town finds out by itself), onCalm() when that begins,
//            swap (for tests: replaces the list "swap" of town.json)
//   A topic can carry a place, the name of a tile: 'library@factory' stands there instead of in its own cell; '@villa' only raises that tile.
//   react(topicId, label)  turns the town, the topic's tile floats up, the rest turns pale and goes out of focus; the newest call wins
//                          the same topic again does nothing while its tile is up; after land() or bloom() the tile
//                          pops up again and the rest turns pale and blurred, without a turn or an exchange
//   typed(k)               k 0..1, how much has been written: the rest of the town goes out of focus by this share
//   land()                 confirmed: the raised tile drops with a thump and the neighbours jump
//   bloom()                the card is done: focus and colour return in a wave that starts at the chosen tile
//   reset()                the tile folds back, the colour returns, then the town turns to the start view
//   anchor(topicId?, at)   { x, y, visible } in px inside the container: top of the building on the topic's tile, or
//                          with at = 'front' the corner of the tile nearest to the viewer; both follow the tile
//   anchorTile(name, at)   the same for a tile by its name in town.json (villa, home, sea ...), whatever stands there
//   setPadding(padding)    glides to the new free area
// Topics listed in town.json under "swap": { topicId: { tile, cell, top } } exchange the whole tile that stands in the
// cell: in the air it turns over, the new building is on its underside. Its files load in the background after the start
// view, or at once when its topic is chosen; it is in graphics memory only while it is needed. Until it is there,
// and for all other topics, the tile that stands there is raised. A tile of the town itself can be named too: it then
// stands in the cell a second time and costs no download and almost no memory.
// land and bloom do nothing while no topic is shown. With reducedMotion everything only fades.
//
// Tiles: town/<name>.bin (shape), <name>.webp (colour with light) and town.json.
// Light is part of the pictures, so shadows turn with the board, as on a real model.

// Tile of each topic.
const TILE = {
  park: 'park', parking: 'factory', playground: 'apartment', library: 'shops', sports: 'factory', market: 'market', seaside: 'sea',
};
// Tiles whose bubble stands higher (m), because it would cover the middle of the tile.
const OVER = { crossroads: 7 };
const FLOAT = 27;                                // m, height of the floating tile; it needs about 22 to turn over
const CLEAR = 20, TURNOVER = [9.5, 0.82];        // m, height at which it begins to turn over; spring of the turn
const MID = -1.75;                               // middle of the tile, about which it turns
const RISE = [13, 0.45], FOLD = [19, 0.9];   // springs: speed (1/s), damping (1 = no overshoot)
const TURN = [11.5, 0.78], SQUASH = [21, 0.32];
const FALL = 850;                                // m/s2, for the thump
const WAVE = 150;                                // m/s, colour coming back
const BLUE = 0x005eb8;
const BLUR = 0.02, OPEN = 0.75;                  // full blur as a share of the width; share of it while no topic is shown
const QUARTER = Math.PI / 2;
const LAG = 27;                                  // ms per picture; a phone that takes longer gets the movement worked out ahead (createReel)

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const ease = (x, a, b) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const pop = (x) => { const y = x - 1; return 1 + 2.4 * y * y * y + 1.4 * y * y; };

const EL = 36 * Math.PI / 180, C = Math.SQRT1_2, SE = Math.sin(EL), CE = Math.cos(EL);
// World metres -> metres on the picture plane, and depth 0..1 as the depth buffer stores it.
const across = (x, z) => (x - z) * C;
const upward = (x, y, z) => y * CE - (x + z) * C * SE;
const NEAR = 300, FAR = 720, DIST = 500;
const spin = (x, z, a) => [x * Math.cos(a) + z * Math.sin(a), z * Math.cos(a) - x * Math.sin(a)];

const loadImage = (src) => new Promise((ok, fail) => {
  const im = new Image();
  im.onload = () => ok(im);
  im.onerror = () => fail(new Error('image ' + src));
  im.src = src;
});
const get = async (url, kind) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(r.status + ' ' + url);
  return r[kind]();
};

/* ---------- drawing with WebGL ---------- */

async function createScene(root, base, plan) {
  const T = await import('../../../../assets/three.module.min.js');
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;left:0;top:0;display:block';
  const attrs = { alpha: true, antialias: false, premultipliedAlpha: true, stencil: false };
  const gl = canvas.getContext('webgl2', attrs);
  if (!gl) throw new Error('no WebGL2');
  const names = Object.keys(plan.tiles);
  const [bins, pics, groundPic] = await Promise.all([
    Promise.all(names.map((n) => get(`${base}${n}.bin`, 'arrayBuffer'))),
    Promise.all(names.map((n) => loadImage(`${base}${n}.webp`))),
    loadImage(`${base}ground.webp`),
  ]);

  const renderer = new T.WebGLRenderer({ canvas, context: gl, ...attrs });
  renderer.setClearColor(0x000000, 0);
  const scene = new T.Scene(), board = new T.Group();
  scene.add(board);
  const cam = new T.OrthographicCamera(-1, 1, 1, -1, NEAR, FAR);
  const trash = [];
  const texture = (im) => {
    const t = new T.Texture(im);
    t.anisotropy = 4; t.needsUpdate = true; trash.push(t);
    return t;
  };

  // Calm picture: softened contrast; the tile pictures are small on purpose, so that tiny details do not flicker.
  // Colour leaves a tile by its own amount (grey); the wave (centre x, z and radius) brings it back.
  const wave = { value: new T.Vector3() };
  const greying = (m, [x, z], grey) => {
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { grey, wave, at: { value: new T.Vector2(x, z) } });
      sh.vertexShader = 'varying vec2 spot;uniform vec2 at;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nspot=position.xz+at;');
      sh.fragmentShader = 'varying vec2 spot;uniform float grey;uniform vec3 wave;\n' + sh.fragmentShader.replace('#include <dithering_fragment>', `
        float g=grey*(wave.z>0.?smoothstep(wave.z-14.,wave.z,distance(spot,wave.xy)):1.);
        vec3 rgb=mix(vec3(.84,.83,.81),gl_FragColor.rgb,.74);
        float l=dot(rgb,vec3(.3,.59,.11));
        gl_FragColor.rgb=mix(rgb,mix(vec3(l),rgb,.75)*.45+.49,g);  // paler, still its own colour`);
    };
    return m;
  };

  const blocks = {};
  // One tile in cell n: its shape with two materials, whole and cut off at the ground.
  function build(n, bin, pic) {
    const [count, indices] = new Uint32Array(bin, 0, 2);
    const q = new Int16Array(bin, 8, count * 4);
    const p = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) for (let j = 0; j < 3; j++) p[i * 3 + j] = q[i * 4 + j] / 200;
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(p, 3));
    g.setAttribute('uv', new T.BufferAttribute(new Uint16Array(bin, 8 + count * 8, count * 2), 2, true));
    g.setIndex(new T.BufferAttribute(new (count > 65535 ? Uint32Array : Uint16Array)(bin, 8 + count * 12, indices), 1));
    const map = new T.Texture(pic);
    map.anisotropy = 4; map.needsUpdate = true;
    return { ...stand(n, g, map), p, dispose() { this.leave(); g.dispose(); map.dispose(); } };
  }
  // The same shape and picture can stand in several cells.
  function stand(n, g, map) {
    const { pos } = plan.tiles[n], { grey } = blocks[n];
    const mesh = new T.Mesh(g, greying(new T.MeshBasicMaterial({ map }), pos, grey));
    mesh.position.y = -MID;
    blocks[n].pivot.add(mesh);
    const leave = () => { mesh.parent.remove(mesh); mesh.material.dispose(); };
    return { g, map, mesh, leave, dispose: leave };
  }
  const extra = {};                              // tiles that take the place of another one, by topic
  const shapes = names.map((n, k) => {
    const { pos } = plan.tiles[n], group = new T.Group();
    group.position.set(pos[0], 0, pos[1]);
    board.add(group);
    const pivot = new T.Group(), back = new T.Group();   // back: the underside of a tile that turns over
    pivot.position.y = MID; back.rotation.x = Math.PI;
    pivot.add(back); group.add(pivot);
    blocks[n] = { group, pivot, back, grey: { value: 0 } };
    const own = blocks[n].own = build(n, bins[k], pics[k]);
    trash.push(own);
    return { pos, p: own.p };
  });

  { // Soft shadow of the town on the table.
    const { y, half } = plan.ground;
    const g = new T.PlaneGeometry(half * 2, half * 2);
    const m = new T.MeshBasicMaterial({ map: texture(groundPic), transparent: true });
    const mesh = new T.Mesh(g, m);
    mesh.rotation.x = -Math.PI / 2; mesh.position.y = y; mesh.renderOrder = -1;   // first, so that dipping tiles stay clean
    trash.push(g, m);
    board.add(mesh);
  }

  // Under each tile: its core, seen while it turns over, the bare ground it leaves and its shadow there.
  {
    const slab = new T.BoxGeometry(plan.cell - 0.3, 1.7, plan.cell - 0.3), flat = new T.PlaneGeometry(plan.cell, plan.cell);
    const inside = new T.MeshBasicMaterial({ color: 0xb9b4ac });
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d'), d = x.createRadialGradient(64, 64, 10, 64, 64, 64);
    [[0, 0.3], [0.55, 0.2], [1, 0]].forEach(([at, a]) => d.addColorStop(at, `rgba(40,45,55,${a})`));
    x.fillStyle = d; x.fillRect(0, 0, 128, 128);
    const dark = texture(c);
    trash.push(slab, flat, inside);
    names.forEach((n) => {
      const b = blocks[n], core = b.core = new T.Mesh(slab, inside);
      const ground = [0xd6d1c8, 0xa9a59e, 0xc9c5bd, 0, 0xb9b4ac, 0xbdb8b0].map((color) => greying(new T.MeshBasicMaterial({ color }), plan.tiles[n].pos, b.grey));
      const bare = b.bare = new T.Mesh(slab, ground);
      const shade = b.shade = new T.Mesh(flat, new T.MeshBasicMaterial({ map: dark, transparent: true, depthWrite: false }));
      shade.rotation.x = -Math.PI / 2;
      core.visible = bare.visible = shade.visible = false;
      trash.push(...ground, shade.material);
      b.pivot.add(core); b.group.add(bare, shade);
    });
  }

  // Blue edge of each tile, shown when the tile is selected.
  const edges = {};
  {
    const w = 2, h = 2.3, s = plan.cell;
    const a = new T.BoxGeometry(s + 0.1, h, w), b = new T.BoxGeometry(w, h, s + 0.1);
    trash.push(a, b);
    names.forEach((n) => {
      const m = new T.MeshBasicMaterial({ color: BLUE, transparent: true }), group = new T.Group();
      [[a, 0, 1], [a, 0, -1], [b, 1, 0], [b, -1, 0]].forEach(([g, x, z]) => {
        const e = new T.Mesh(g, m), r = (s - w) / 2 + 0.05;
        e.position.set(x * r, 0.55 - h / 2, z * r);
        group.add(e);
      });
      group.visible = false;
      trash.push(m);
      blocks[n].pivot.add(group);
      edges[n] = { group, m };
    });
  }

  // Focus blur: gathers neighbours by their own blur size, so sharp things keep clean edges.
  const target = new T.WebGLRenderTarget(4, 4, { minFilter: T.LinearMipmapLinearFilter, magFilter: T.LinearFilter, generateMipmaps: true });
  target.depthTexture = new T.DepthTexture(4, 4, T.UnsignedIntType);
  const u = {
    pic: { value: target.texture }, dep: { value: target.depthTexture }, px: { value: new T.Vector2() },
    spot: { value: new T.Vector2() }, most: { value: 1 }, count: { value: 32 }, step0: { value: 0 },
    wave, ax: { value: new T.Vector4() }, az: { value: new T.Vector4() },
  };
  const blurMat = new T.ShaderMaterial({
    uniforms: u, depthTest: false, depthWrite: false, blending: T.NoBlending,
    vertexShader: 'varying vec2 w;void main(){w=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `
      precision highp float;
      varying vec2 w; uniform sampler2D pic; uniform highp sampler2D dep;
      uniform vec2 px, spot; uniform float most, step0; uniform int count;
      uniform vec3 wave; uniform vec4 ax, az;      // ax, az: picture position and depth -> x and z on the board
      float size(float z, vec2 p){
        vec4 q=vec4(p,min(z,.93),1.); vec2 g=vec2(dot(ax,q),dot(az,q)), d=abs(g-spot);
        float s=most*smoothstep(20.,52.,max(d.x,d.y));     // sharp on the chosen tile, more blurred with the distance from it
        if(wave.z>0.) s*=smoothstep(wave.z-14.,wave.z+10.,distance(g,wave.xy));
        return s;
      }
      void main(){
        float z=texture2D(dep,w).r, k=size(z,w), n=1.; vec4 a=textureLod(pic,w,0.);
        for(int i=0;i<96;i++){
          if(i>=count) break;
          float R=most*sqrt((float(i)+.6)/float(count)), A=float(i)*2.39996;
          vec2 o=w+vec2(cos(A),sin(A))*px*R;
          float zz=texture2D(dep,o).r, m=size(zz,o);
          if(zz>z) m=min(m,k*2.);
          float x=smoothstep(R-.7,R+.7,m);
          a+=mix(a/n,textureLod(pic,o,step0*smoothstep(1.,4.,m)),x); n+=1.;
        }
        gl_FragColor=a/n;
      }`,
  });
  const quad = new T.PlaneGeometry(2, 2), flat = new T.Scene(), flatCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  flat.add(new T.Mesh(quad, blurMat));
  trash.push(quad, blurMat, target, target.depthTexture);

  let w = 0, h = 0, ratio = 0, rest = null;
  const dir = new T.Vector3(C * CE, SE, C * CE), right = new T.Vector3(C, 0, -C), up = new T.Vector3(-C * SE, CE, -C * SE);
  cam.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(right, up, dir));
  root.prepend(canvas);

  return {
    canvas, shapes,
    // Puts a replacement tile into graphics memory, or takes it out again. made: the cell its picture was made for.
    add(id, { bin, pic }, n, made = n) { extra[id] = build(n, bin, pic); extra[id].mesh.rotation.y = (plan.tiles[n].turn - plan.tiles[made].turn) * QUARTER; extra[id].mesh.visible = false; renderer.initTexture(extra[id].map); },
    // A tile of the town once more in cell n, turned the way that cell looks out.
    again(id, name, n) {
      const { g, map } = blocks[name].own;
      extra[id] = stand(n, g, map);
      extra[id].mesh.visible = false;
      extra[id].mesh.rotation.y = (plan.tiles[n].turn - plan.tiles[name].turn) * QUARTER;
    },
    remove(id) { if (extra[id]) { extra[id].dispose(); delete extra[id]; } },
    // The state s as a town at rest; what is drawn has to be copied at once.
    shot(s) { this.draw({ ...s, moving: false, still: true }); return canvas; },
    settle() { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); },
    draw(s) {
      const dpr = window.devicePixelRatio || 1;
      // Fewer pixels while moving, full detail for the picture that stays.
      const want = s.sharp ? s.sharp : s.moving ? Math.min(dpr, s.slow ? 1 : 1.5) : Math.min(dpr, s.still ? 2 : 3, Math.sqrt(2.4e6 / (s.w * s.h)));
      if (w !== s.w || h !== s.h || ratio !== want || rest === s.moving) {
        w = s.w; h = s.h; ratio = want; rest = !s.moving;
        renderer.setPixelRatio(ratio);
        renderer.setSize(w, h);
        // The still picture is drawn larger and scaled down, which smooths the edges.
        const more = s.moving ? 1 : clamp(Math.sqrt(3.5e6 / (canvas.width * canvas.height)), 1, s.still ? 1.5 : 2);
        target.setSize(Math.round(canvas.width * more), Math.round(canvas.height * more));
        u.px.value.set(1 / canvas.width, 1 / canvas.height);
      }
      if (s.crop) { renderer.setScissorTest(true); renderer.setScissor(0, s.h - s.crop, s.w, s.crop); } else renderer.setScissorTest(false);
      const hw = s.half, hh = hw * h / w;
      cam.left = -hw; cam.right = hw; cam.top = hh; cam.bottom = -hh;
      cam.position.set(0, 0, 0).addScaledVector(right, s.u).addScaledVector(up, s.v).addScaledVector(dir, DIST);
      cam.updateProjectionMatrix();
      board.rotation.y = s.yaw;
      for (const n in edges) { const k = s.edge[n] || 0; edges[n].group.visible = k > 0.01; edges[n].m.opacity = k; }
      wave.value.set(s.wave.x, s.wave.z, s.wave.r);
      for (const n in blocks) {
        const b = blocks[n], { y, q, on, flip } = s.tile[n], top = (on && extra[on]) || b.own, a = flip ? flip.a : 0;
        const under = flip ? (flip.to && extra[flip.to]) || b.own : null;
        // The tile that turned over is hung upright again: it looks the same either way.
        [b.top, b.under].forEach((it) => { if (it && it !== top && it !== under) it.mesh.visible = false; });
        if (b.top !== top) b.pivot.add(top.mesh);
        if (under && b.under !== under) b.back.add(under.mesh);
        b.top = top; b.under = under;
        b.group.position.y = y; b.pivot.rotation.x = a;
        // While it turns, the one building goes and the other comes: neither swings through the town.
        const old = 1 - ease(a, 1, 2.2), young = ease(a, 0.9, 2.3);
        top.mesh.visible = old > 0.01; top.mesh.scale.y = Math.max(0.01, old) * (1 + q);
        if (under) { under.mesh.visible = young > 0.01; under.mesh.scale.y = Math.max(0.01, young) * (1 + q); }
        // In the air the blue edge is as high as the whole tile, on the ground as thin as everywhere else.
        const down = 1 - clamp(y / 8, 0, 1), e = edges[n].group;
        e.scale.y = 2 - down; e.position.y = 1.2 + 0.55 * down;
        b.core.visible = y > 1;
        // The bare ground fills the gap under the tile and no more: at full height it would cover water and ponds, which lie below
        // the tile's edge, whenever the tile hops a little.
        const gap = clamp(y / 1.7, 0.01, 1);
        b.bare.visible = y > 0.05; b.bare.scale.y = gap; b.bare.position.y = -1.72 + 0.85 * gap - y;
        b.shade.visible = y > 0.3; b.shade.position.y = 0.05 - y; b.shade.material.opacity = clamp(y / 8, 0, 1);
        b.grey.value = s.tile[n].grey;
      }
      // Nothing is blurred: while moving the town is drawn straight to the screen, at rest it is only scaled down.
      const sharp = s.blur < 0.2;
      if (sharp && s.moving) { renderer.setRenderTarget(null); renderer.render(scene, cam); return; }
      {
        const cos = Math.cos(s.yaw), sin = Math.sin(s.yaw), far0 = DIST - NEAR, deep = FAR - NEAR;
        // World x and z of a point on the picture: middle, then per picture width, height and depth; then turned back.
        const X = [2 * hw * C, -2 * hh * C * SE, -deep * C * CE, 0], Z = [-2 * hw * C, -2 * hh * C * SE, -deep * C * CE, 0];
        X[3] = (s.u - hw) * C - (s.v - hh) * C * SE + far0 * C * CE;
        Z[3] = -(s.u - hw) * C - (s.v - hh) * C * SE + far0 * C * CE;
        u.ax.value.fromArray(X.map((x, i) => x * cos - Z[i] * sin));
        u.az.value.fromArray(Z.map((z, i) => z * cos + X[i] * sin));
      }
      u.spot.value.set(s.x, s.z);
      u.most.value = Math.max(1, s.blur * ratio);
      u.count.value = sharp ? 0 : s.moving ? 28 : s.still ? 48 : 96;
      // Samples read a copy of the picture reduced to about the distance between them, so no grid shows.
      u.step0.value = Math.max(0, Math.log2(1.4 * u.most.value / Math.sqrt(u.count.value || 1) * target.width / canvas.width));
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, cam);
      renderer.setRenderTarget(null);
      renderer.render(flat, flatCam);
    },
    dispose() {
      for (const id in extra) extra[id].dispose();
      trash.forEach((t) => t.dispose());
      renderer.dispose();
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      canvas.remove();
    },
  };
}

/* ---------- drawing without WebGL: four still pictures, one per quarter turn ---------- */

async function createStill(root, base, plan) {
  const pics = await Promise.all([0, 1, 2, 3].map((k) => loadImage(`${base}still${k}.webp`)));
  pics.forEach((im) => { im.alt = ''; im.style.cssText = 'position:absolute;left:0;top:0;max-width:none;transition:opacity .2s'; });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%';
  const line = document.createElementNS(svg.namespaceURI, 'polygon');
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', '#005eb8');
  line.setAttribute('stroke-linejoin', 'round');
  svg.append(line);
  root.prepend(...pics, svg);
  return {
    draw(s) {
      const k = s.w / 2 / s.half, turn = Math.round(s.yaw / QUARTER);
      const X = (a) => s.w / 2 + (a - s.u) * k, Y = (b) => s.h / 2 - (b - s.v) * k;
      pics.forEach((im, i) => {
        const [u0, u1, , v1] = plan.still[i];
        im.style.width = (u1 - u0) * k + 'px';
        im.style.transform = `translate(${X(u0)}px,${Y(v1)}px)`;
        im.style.opacity = i === ((turn % 4) + 4) % 4 ? 1 : 0;
      });
      const n = Object.keys(s.edge).sort((a, b) => s.edge[b] - s.edge[a])[0];
      line.style.opacity = n ? s.edge[n] : 0;
      if (!n) return;
      const r = plan.cell / 2 - 0.8, [x, z] = plan.tiles[n].pos;
      line.setAttribute('stroke-width', 2 * k);
      line.setAttribute('points', [[-r, -r], [r, -r], [r, r], [-r, r]].map(([a, b]) => {
        const [p, q] = spin(x + a, z + b, turn * QUARTER);
        return X(across(p, q)) + ',' + Y(upward(p, 0.3, q));
      }).join(' '));
    },
    dispose() { pics.forEach((im) => im.remove()); svg.remove(); },
  };
}

/* ---------- the movement worked out ahead and played by the phone itself ---------- */

// For phones that hold pages back (low power mode) or draw slowly. The town moves by the same rules, but a little ahead of
// time: every few pictures form a strip, and the phone passes the strips through a window at 60 pictures a second.
const BEAT = 1000 / 60, COLS = 3, ROWS = 2, AHEAD = 300, SHARP = 1;  // ms per picture; pictures per strip, at most; ms worked out ahead; pixels per px while moving
function createReel(root) {
  const box = document.createElement('div');
  box.style.cssText = 'position:absolute;inset:0;overflow:hidden;isolation:isolate';
  root.prepend(box);
  const clock = () => performance.now();          // the time line of the page itself stands still while the page works
  const OUT = 'translate(-300vw,0px)';
  // The pictures carry the colour of the page: a new one covers what stood there before. So nothing has to vanish at an exact
  // moment, and if a picture reaches the screen late, the one before it is still seen.
  let paper = 'rgb(232,232,232)', level = 0;
  for (let e = root; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && c !== 'transparent' && !/, 0\)$/.test(c)) { paper = c; break; } }
  // The same few sheets are used again and again: phones give a page little memory for pictures.
  const sheets = [], stills = [];
  const off = (it) => { it.motion?.cancel(); it.motion = null; it.from = Infinity; };
  function free_(list, make) {
    // Seen now is the uppermost that has begun, of sheets and stills alike; what lies under it is free, and what never came.
    const now = clock(), top = Math.max(0, ...[...sheets, ...stills].filter((x) => x.from <= now - 40).map((x) => x.nr));
    let it = list.find((x) => x.from === Infinity || (x.nr < top && x.from <= now));
    if (!it) { it = make(); list.push(it); box.append(it.el); }
    off(it);                                     // outside the window while it is painted
    it.el.style.zIndex = it.nr = ++level;
    return it;
  }
  const size = (c, W, H) => { if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } };
  return {
    clock, paper,
    // A sheet for some pictures of W x H pixels, W0 pixels per px of the page, in a window as large as one picture.
    // Safari cuts sheets over 2000 px into pieces and leaves out those it does not see coming: a large screen gets fewer pictures.
    strip(W, H, W0) {
      const w = W / W0, h = H / W0, cols = clamp(Math.floor(1950 / w), 1, COLS), rows = clamp(Math.floor(1950 / h), 1, ROWS);
      const it = free_(sheets, () => {
        const el = document.createElement('div'), sheet = document.createElement('canvas');
        el.style.cssText = 'position:absolute;left:0;top:0;overflow:hidden';
        sheet.style.cssText = `position:absolute;left:0;top:0;will-change:transform;transform:${OUT}`;
        el.append(sheet);
        return { el, sheet, g: sheet.getContext('2d') };
      });
      size(it.sheet, W * cols, H * rows);
      Object.assign(it.el.style, { width: w + 'px', height: h + 'px' });
      Object.assign(it.sheet.style, { width: w * cols + 'px', height: h * rows + 'px' });
      it.g.fillStyle = paper; it.g.fillRect(0, 0, W * cols, H * rows);
      return Object.assign(it, { w, h, cols, room: cols * rows });
    },
    // Shows the n pictures of a strip from `when` on, each for `beat` ms; the last one stays.
    play(it, n, beat, when) {
      const frames = [];
      for (let k = 0; k < n; k++) for (const offset of [k / n, (k + 1) / n]) frames.push({ offset, transform: `translate(${-(k % it.cols) * it.w}px,${-Math.floor(k / it.cols) * it.h}px)` });
      it.motion = it.sheet.animate(frames, { duration: n * beat, fill: 'forwards' });
      it.motion.startTime = it.from = when;
    },
    // What was to come from `when` on is not wanted any more.
    forget(when) { [...sheets, ...stills].forEach((it) => { if (it.from >= when) off(it); }); },
    // The picture of the town at rest, on top of all from `when` on.
    rest(pic, s, when) {
      const it = free_(stills, () => {
        const el = document.createElement('canvas');
        el.style.cssText = `position:absolute;left:0;top:0;will-change:transform;transform:${OUT}`;
        return { el, g: el.getContext('2d') };
      });
      size(it.el, pic.width, pic.height);
      Object.assign(it.el.style, { width: s.w + 'px', height: s.h + 'px' });
      it.g.fillStyle = paper; it.g.fillRect(0, 0, pic.width, pic.height);
      it.g.drawImage(pic, 0, 0);
      it.motion = it.el.animate([{ transform: 'translate(0px,0px)' }, { transform: 'translate(0px,0px)' }], { duration: 100, fill: 'forwards' });
      it.motion.startTime = it.from = when;
    },
    hide(on) { box.style.visibility = on ? 'hidden' : ''; },
  };
}

/* ---------- speech bubble ---------- */

function createBubble(root) {
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = 'position:absolute;left:0;top:0;opacity:0;pointer-events:none;will-change:transform';
  const text = document.createElement('div');
  text.style.cssText = 'box-sizing:border-box;padding:13px 22px 14px;border-radius:18px;background:#005eb8;color:#fff;'
    + 'font-size:var(--fs-bubble,26px);font-weight:800;line-height:1.25;letter-spacing:-.02em;white-space:nowrap;'
    + 'text-align:center;box-shadow:0 8px 20px rgba(0,50,110,.24)';
  const tail = document.createElement('div');
  tail.style.cssText = 'position:absolute;top:100%;margin:-1px 0 0 -12px;border:12px solid transparent;border-top:15px solid #005eb8;border-bottom:0';
  el.append(text, tail);
  root.append(el);
  let w = 0, h = 0;
  return {
    set(label, room) {
      text.textContent = label;
      text.style.whiteSpace = 'nowrap';
      text.style.maxWidth = room - 20 + 'px';
      if (text.scrollWidth > room - 20) text.style.whiteSpace = 'normal';
      w = el.offsetWidth; h = el.offsetHeight;
    },
    get height() { return h + 15; },
    place(x, y, k, room, top) {
      const left = clamp(x - w / 2, 10, Math.max(10, room - w - 10));
      const at = clamp(x - left, 30, w - 30);
      tail.style.left = at + 'px';
      el.style.transformOrigin = `${at}px ${h + 15}px`;
      el.style.transform = `translate(${left}px,${Math.max(top + 6, y - h - 15)}px) scale(${k > 0 ? 0.6 + 0.4 * pop(k) : 0.6})`;
      el.style.opacity = clamp(k * 3, 0, 1);
    },
  };
}

/* ---------- town ---------- */

export async function createTown(container, {
  assetBase = 'assets/', reducedMotion = false, bubble: ownBubble = true, padding = {}, onFrame = null, swap = null, calm = false, onCalm = null,
} = {}) {
  const pace = [];                               // ms between pictures while the files load; the middle one counts, single hitches do not
  let pacing = requestAnimationFrame(function beat(t) { pace.push(t); pacing = pace.length < 60 ? requestAnimationFrame(beat) : 0; });
  const base = assetBase.replace(/\/?$/, '/') + 'town/';
  const plan = await get(`${base}town.json`, 'json');

  const root = document.createElement('div');
  root.style.cssText = 'position:absolute;inset:0;overflow:hidden';
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  container.append(root);

  let scene = null, still = null, gone = false;
  try {
    scene = await createScene(root, base, plan);
  } catch (e) {
    console.info('town: still pictures are used (' + e.message + ')');
    try { still = await createStill(root, base, plan); } catch (e2) { root.remove(); throw e2; }
  }
  const bubble = ownBubble ? createBubble(root) : null;

  // Size of the whole town on the picture plane for each quarter turn.
  const sides = [0, 1, 2, 3].map((k) => {
    const b = { u0: 1e9, u1: -1e9, v0: 1e9, v1: -1e9 };
    const add = (x, y, z) => {
      const [p, q] = spin(x, z, k * QUARTER), a = across(p, q), c = upward(p, y, q);
      b.u0 = Math.min(b.u0, a); b.u1 = Math.max(b.u1, a); b.v0 = Math.min(b.v0, c); b.v1 = Math.max(b.v1, c);
    };
    if (scene) scene.shapes.forEach(({ pos, p }) => { for (let i = 0; i < p.length; i += 3) add(pos[0] + p[i], p[i + 1], pos[1] + p[i + 2]); });
    else Object.values(plan.tiles).forEach(({ pos: [x, z], top }) => [-1, 1].forEach((i) => [-1, 1].forEach((j) => { add(x + i * 20.5, -1.7, z + j * 20.5); add(x + i * 9, top, z + j * 9); })));
    return b;
  });
  const wide = Math.max(...sides.map((b) => b.u1 - b.u0)), tall = Math.max(...sides.map((b) => b.v1 - b.v0));

  const names = Object.keys(plan.tiles), list = still ? {} : swap || plan.swap || {};
  // Exchange that belongs to a topic with or without a place: { tile, cell, top, made }, or null.
  const known = {};
  function swapOf(id) {
    if (id in known) return known[id];
    const [topic, at] = id.split('@'), it = list[topic];
    return known[id] = it ? { ...it, cell: at || it.cell, made: it.cell } : null;
  }
  function cell(name, over = 0) {
    const tile = Object.hasOwn(plan.tiles, name) ? plan.tiles[name] : null;
    return tile && { name, tile, x: tile.pos[0], z: tile.pos[1], over };
  }
  function place(id) {
    if (!id) return null;
    const it = swapOf(id), [topic, at] = id.split('@'), name = it ? it.cell : at || TILE[topic];
    return cell(name, it ? 0 : OVER[name]);
  }

  const free = { top: 0, right: 0, bottom: 0, left: 0, ...padding };
  const size = () => ({ w: Math.max(1, root.clientWidth), h: Math.max(1, root.clientHeight) });
  // What is drawn now. Every value moves from where it is, so a new request never causes a jump.
  const s = { ...size(), edge: {}, tile: {}, wave: { x: 0, z: 0, r: 0 }, moving: false, slow: false };
  // Each tile: height y, stretch q, their speeds, amount of grey.
  // on: topic whose tile stands here instead of the town's own (null: own); flip: { to, a, va } while the tile turns over to another one.
  names.forEach((n) => { s.tile[n] = { y: 0, vy: 0, q: 0, vq: 0, grey: 0, on: null, flip: null }; });
  const heightOf = (n, on) => (on ? swapOf(on).top || plan.tiles[swapOf(on).tile].top : plan.tiles[n].top);
  const topOf = (n, st = s) => { const { on, flip } = st.tile[n], h = heightOf(n, on); return flip ? h + (heightOf(n, flip.to) - h) * ease(flip.a, 0.9, 2.3) : h; };
  const goal = { yaw: 0 }, speed = {};
  // phase of the chosen tile: wait (the town turns) -> up -> drop -> down
  let level = reducedMotion ? 1 : 0;             // share of the full blur, see typed()
  let picked = null, phase = '', blooming = false, label = '', said = '', bubbleK = 0, riseAt = 0, bubbleAt = 0, turnAt = 0;
  let kicks = [];                                // pushes to tiles that come a little later: { at, n, vy, vq }

  // Files of the replacement tiles. They stay in memory packed; the unpacked picture lives only while it is used.
  const files = {}, live = {}, own = (tile) => !!plan.tiles[tile];
  const fetchTile = (tile) => files[tile] || (files[tile] = Promise.all([
    get(`${base}${tile}.bin`, 'arrayBuffer'), get(`${base}${tile}.webp`, 'blob'),
  ]).catch((e) => { delete files[tile]; throw e; }));
  async function bring(id) {                     // chosen: into graphics memory as soon as possible
    if (live[id]) return;
    const it = swapOf(id);
    if (own(it.tile)) { scene.again(id, it.tile, it.cell); live[id] = 'ready'; return; }
    live[id] = 'loading';
    let url = '';
    try {
      const [bin, blob] = await fetchTile(it.tile);
      url = URL.createObjectURL(blob);
      const pic = await loadImage(url);
      await pic.decode();
      if (gone || !picked || picked.id !== id) { delete live[id]; return; }
      scene.add(id, { bin, pic }, it.cell, it.made);
      live[id] = 'ready';
      if (reducedMotion || (!raf && !reel)) go(); else if (reel) { wish(); go(); }
    } catch (e) {
      delete live[id];
      console.info('town: the tile stays (' + e.message + ')');
    } finally { URL.revokeObjectURL(url); }
  }
  function release() {                           // whatever is neither seen nor wanted leaves graphics memory
    for (const id in live) {
      if (live[id] === 'ready' && s.tile[swapOf(id).cell].on !== id && s.tile[swapOf(id).cell].flip?.to !== id && !(picked && picked.id === id)) { scene.remove(id); delete live[id]; }
    }
  }
  // Which tile should stand in cell n now.
  const wanted = (n) => {
    if (!picked || picked.name !== n || phase === 'wait') return picked && picked.name === n ? s.tile[n].on : null;
    if (!swapOf(picked.id)) return null;
    return live[picked.id] === 'ready' ? picked.id : s.tile[n].on;
  };

  // Quarter turn that brings the topic's tile to the front with the lowest buildings before it; then the shortest way.
  function bestYaw(p) {
    const now = Math.round(goal.yaw / QUARTER), list = [];
    for (let k = -2; k <= 2; k++) {
      const yaw = (now + k) * QUARTER, [x, z] = spin(p.x, p.z, yaw);
      let hidden = 0;
      names.forEach((n) => {
        const [a, b] = spin(...plan.tiles[n].pos, yaw), before = (a + b - x - z) / plan.cell;
        if (before > 0.5 && Math.abs(across(a - x, b - z)) < plan.cell) hidden += plan.tiles[n].top / before;   // whatever stands there now folds back
      });
      list.push({ yaw, front: Math.round((x + z) / plan.cell), hidden: Math.round(hidden), way: Math.abs(yaw - s.yaw) });
    }
    return list.sort((a, b) => b.front - a.front || a.hidden - b.hidden || a.way - b.way)[0].yaw;
  }
  function aim() {
    const k = ((Math.round(goal.yaw / QUARTER) % 4) + 4) % 4, b = sides[k];
    const fw = Math.max(60, s.w - free.left - free.right), fh = Math.max(60, s.h - free.top - free.bottom);
    const scale = Math.min((fw - 8) / wide, (fh - 8) / tall);
    goal.half = s.w / 2 / scale;
    goal.u = (b.u0 + b.u1) / 2 + (s.w / 2 - free.left - fw / 2) / scale;
    goal.v = (b.v0 + b.v1) / 2 + (free.top + fh / 2 - s.h / 2) / scale;
    const [x, z] = picked ? spin(picked.x, picked.z, goal.yaw) : [0, 0];
    goal.x = picked ? picked.x : 0; goal.z = picked ? picked.z : 0;
    goal.blur = blooming && !s.wave.r ? 0 : s.w * BLUR * (picked ? 1 : reducedMotion ? 0 : OPEN) * level;  // the wave itself takes the blur away
  }
  const KEYS = ['yaw', 'half', 'u', 'v', 'x', 'z', 'blur'];
  const NEAR_ENOUGH = { yaw: 0.002, half: 0.05, u: 0.05, v: 0.05, x: 0.1, z: 0.1, blur: 0.1 };

  function where(p, front, st = s) {
    const k = st.w / 2 / st.half, [x, z] = spin(p.x, p.z, st.yaw), lift = still ? 0 : st.tile[p.name].y;
    const high = front ? lift : Math.max(2, lift + topOf(p.name, st) + 0.5 + p.over);
    const r = front ? plan.cell / 2 * Math.max(Math.abs(Math.cos(st.yaw)), Math.abs(Math.sin(st.yaw))) : 0;
    const X = st.w / 2 + (across(x, z) - st.u) * k;
    const Y = st.h / 2 - (upward(x + r, high, z + r) - st.v) * k;
    return { x: X, y: Y, visible: X >= 0 && X <= st.w && Y >= 0 && Y <= st.h };
  }
  // How it will stand when the movement is over: signs are laid out for that, and path() says how they get there.
  function final() {
    const up = picked && (phase === 'wait' || phase === 'up'), tile = {};
    names.forEach((n) => { const mine = picked && picked.name === n; tile[n] = { y: mine && up ? FLOAT : 0, on: mine ? wanted(n) : null, flip: null }; });
    return { w: s.w, h: s.h, yaw: goal.yaw, half: goal.half, u: goal.u, v: goal.v, tile };
  }
  function draw() {
    if (gone) return;
    if (still || !reel) (still || scene).draw(s);
    if (bubble) {
      const p = said && place(said);
      if (p) { const { x, y } = where(p); bubble.place(x, y - 2, bubbleK, s.w, free.top); }
    }
    if (onFrame) onFrame();
  }

  cancelAnimationFrame(pacing);
  const gaps = pace.slice(1).map((t, i) => t - pace[i]).sort((a, b) => a - b);
  // Phones that draw slowly: the movement is worked out ahead (createReel).
  let reel = null, tired = (calm || (gaps.length > 7 && gaps[gaps.length >> 1] > LAG)) && !!window.structuredClone;
  let tape = [], pump = 0, planned = 0, joint = 0, lead = 60, beat = BEAT * 2, busyReel = false, lowAtRest = free.bottom;   // tape: what is shown when, [{ t, snap }]
  const take = () => structuredClone({ s, speed, kicks, phase });
  function put(snap) {
    const c = structuredClone(snap);
    Object.assign(s, c.s); Object.assign(speed, c.speed); kicks = c.kicks; phase = c.phase;
  }
  const seenAt = (t) => { let k = tape.length - 1; while (k > 0 && tape[k].t > t) k--; return tape[k]; };
  function startReel() {
    reel = createReel(root);
    s.moving = false;
    reel.rest(scene.shot(s), s, 0);
    scene.canvas.style.visibility = 'hidden';
    if (onCalm) onCalm();
  }
  // A new wish: it takes over from what is seen a moment from now, so nothing jumps. Before any change of the state.
  function wish() {
    if (!reel || still || planned) return;
    joint = reel.clock() + lead;
    if (!tape.length) tape = [{ t: reel.clock() - beat, snap: { ...take(), low: lowAtRest } }];   // at rest: it stands like this until then
    else { const k = seenAt(joint); put(k.snap); tape = tape.filter((f) => f.t <= k.t); }
  }
  function plan_() {
    if (planned) return;
    clearTimeout(pump); pump = 0; busyReel = true;
    // The page lays itself out first (the box may change its size), so one tap is worked out once.
    planned = requestAnimationFrame(() => { planned = setTimeout(() => { planned = 0; work(true); }, 0); });
  }
  function work(first = false) {
    pump = 0;
    if (gone || still) return;
    const t0 = reel.clock();
    let when = first ? joint : tape[tape.length - 1].t + beat;
    if (first) { s.slow = false; reel.forget(joint); }
    const low = Math.min(...tape.slice(-1).map((f) => f.snap.low), free.bottom);
    const ratio = Math.min(window.devicePixelRatio || 1, SHARP), W = Math.max(1, Math.floor(s.w * ratio)), 
      // Only the part of the box where the town is or was; the rest lies under the boards.
      tall = Math.min(s.h, s.h - Math.min(free.bottom, low) + 40), H = Math.max(1, Math.floor(tall * ratio));
    const strip = reel.strip(W, H, ratio), made = [];
    let n = 0, more = true;
    while (n < strip.room && more) {
      seen = roomy();
      more = step(when + n * beat, beat);
      scene.draw({ ...s, moving: true, crop: tall, sharp: ratio });
      strip.g.drawImage(scene.canvas, 0, 0, W, H, n % strip.cols * W, Math.floor(n / strip.cols) * H, W, H);
      made.push({ ...take(), low: more ? low : free.bottom }); n++;
    }
    scene.settle();                               // waits until the pictures are really there
    const cost = reel.clock() - t0, late = Math.max(0, reel.clock() + 30 - when);
    if (late) { when += late; kicks.forEach((k) => { k.at += late; }); made.forEach((m) => m.kicks.forEach((k) => { k.at += late; })); riseAt += late; turnAt += late; }
    if (first) lead = clamp(lead * 0.5 + (cost + 60) * 0.5, 60, 200);
    (window.__reel ||= []).push({ first, n, cost, late });
    if (cost > n * beat * 0.8 && beat < 30) beat = BEAT * 2;   // too slow for 60: an even 30
    reel.play(strip, n, beat, when);
    if (first) tape = tape.filter((f) => f.t < when);
    made.forEach((snap, k) => tape.push({ t: when + k * beat, snap }));
    const now = reel.clock();
    while (tape.length > 2 && tape[1].t < now - 200) tape.shift();
    if (onFrame) onFrame();
    if (more) pump = setTimeout(work, Math.max(0, when + n * beat - AHEAD - now));
    else {
      const end = when + n * beat;
      pump = setTimeout(() => {
        pump = 0;
        if (gone || still) return;
        s.moving = false;
        reel.rest(scene.shot(s), s, Math.max(end, reel.clock() + 30));
        pump = setTimeout(() => { pump = 0; tape = []; busyReel = false; lowAtRest = free.bottom; release(); finish(); if (onFrame) onFrame(); }, Math.max(0, end - reel.clock()));
      }, 0);
    }
  }

  let raf = 0, last = 0, frames = 0, spent = 0, waiting = [];
  const finish = () => { const list = waiting; waiting = []; list.forEach((f) => f()); };

  // Spring towards a goal in small equal steps, so that it feels the same at every frame rate.
  function spring(o, key, vel, want, [f, damp], dt, small) {
    const n = Math.ceil(dt / 4), h = dt / n / 1000;
    for (let i = 0; i < n; i++) {
      o[vel] = (o[vel] || 0) + (f * f * (want - o[key]) - 2 * damp * f * (o[vel] || 0)) * h;
      o[key] += o[vel] * h;
    }
    if (Math.abs(o[key] - want) < small && Math.abs(o[vel]) < small * 12) { o[key] = want; o[vel] = 0; return false; }
    return true;
  }
  // Pushes the other tiles, the nearest first.
  function ripple(now, vy) {
    names.forEach((n) => {
      if (n === picked.name) return;
      const [x, z] = plan.tiles[n].pos, far = Math.hypot(x - picked.x, z - picked.z) / plan.cell;
      kicks.push({ at: now + far * 45, n, vy: vy / far, vq: 0 });
    });
  }

  // One step of dt ms. Returns true while something still moves.
  function step(now, dt) {
    let busy = false;
    const toward = (x, want, ms) => {
      if (x === want) return x;
      busy = true;
      return x < want ? Math.min(want, x + dt / ms) : Math.max(want, x - dt / ms);
    };
    const f = 11.5, e = Math.exp(-f * dt / 1000);  // follows its goal without overshooting, about 0.55 s
    if (now < turnAt) busy = true;
    else KEYS.forEach((key) => {
      if (key === 'yaw') { speed.pos = s.yaw; busy = spring(speed, 'pos', 'yaw', goal.yaw, TURN, dt, 0.002) || busy; s.yaw = speed.pos; return; }
      const d = s[key] - goal[key], v = speed[key] || 0;
      if (Math.abs(d) < NEAR_ENOUGH[key] && Math.abs(v) < NEAR_ENOUGH[key] * 10) { s[key] = goal[key]; speed[key] = 0; return; }
      const c = v + f * d;
      s[key] = goal[key] + (d + c * dt / 1000) * e;
      speed[key] = (v - f * c * dt / 1000) * e;
      busy = true;
    });

    if (phase === 'wait') {
      busy = true;
      if (now >= riseAt) { phase = 'up'; const t = s.tile[picked.name]; t.vy += 70; t.vq += 1.5; ripple(now, -26); }
    }
    kicks = kicks.filter((k) => {
      if (now < k.at) return true;
      const t = s.tile[k.n]; t.vy += k.vy; t.vq += k.vq;
      return false;
    });
    if (kicks.length) busy = true;
    names.forEach((n) => {
      const t = s.tile[n], mine = picked && picked.name === n;
      // Another building is wanted here: the tile goes up, turns over and, if nobody chose it, comes down again.
      if (!t.flip && wanted(n) !== t.on && t.y > CLEAR) t.flip = { to: wanted(n), a: 0, va: 0 };
      if (t.flip && !spring(t.flip, 'a', 'va', Math.PI, TURNOVER, dt, 0.01)) { t.on = t.flip.to; t.flip = null; }
      const turns = t.flip || wanted(n) !== t.on;
      if (turns) busy = true;
      if (mine && phase === 'drop' && !turns) {
        busy = true;
        t.vy -= FALL * dt / 1000; t.y += t.vy * dt / 1000;
        if (t.y <= 0) { t.y = 0; phase = 'down'; t.vy = 32; t.vq -= 2.6; ripple(now, 50); }
      } else busy = spring(t, 'y', 'vy', turns || (mine && phase === 'up') ? FLOAT : 0, mine || Math.abs(t.y) < 4 ? RISE : FOLD, dt, 0.04) || busy;
      busy = spring(t, 'q', 'vq', 0, SQUASH, dt, 0.0008) || busy;
      t.grey = toward(t.grey, picked && !mine && !(blooming && !s.wave.r) ? 1 : 0, picked ? 320 : 380);
      s.edge[n] = toward(s.edge[n] || 0, mine ? 1 : 0, 180);
    });

    if (blooming && s.wave.r) {
      busy = true;
      s.wave.r += WAVE * dt / 1000;
      if (s.wave.r > 200) { s.wave.r = 0; names.forEach((n) => { s.tile[n].grey = 0; }); s.blur = goal.blur = speed.blur = 0; }
    } else if (s.wave.r) { busy = true; s.wave.r = Math.max(0, s.wave.r - 4 * WAVE * dt / 1000); }

    if (bubble) {
      const mine = picked && said === picked.id;
      if (!mine && bubbleK === 0 && picked) { said = picked.id; bubble.set(label, s.w); busy = true; }
      else if (mine && now < bubbleAt) busy = true;
      else bubbleK = toward(bubbleK, mine ? 1 : 0, mine ? 340 : 110);
    }
    return busy;
  }
  // At the last frame there was no room for the town (the page hides it then), and now there is: it does not grow out of
  // a dot, it is there in its new place. Padding and height change one after the other; only a frame shows a state that holds.
  let seen = true;
  const roomy = () => s.h - free.top - free.bottom >= 90;
  const arrive = () => { if (!seen && roomy()) ['half', 'u', 'v'].forEach((key) => { s[key] = goal[key]; speed[key] = 0; }); };

  function tick(now) {
    raf = 0;
    if (gone) return;
    const dt = last ? Math.min(50, now - last) : 16;
    if (last && !s.slow && ++frames > 3) {
      spent += now - last;
      if (frames === 15) { s.slow = spent / 12 > LAG; tired = tired || (s.slow && !!window.structuredClone); frames = 3; spent = 0; }
    }
    last = now;
    seen = roomy();
    s.moving = step(now, dt);
    draw();
    if (s.moving) raf = requestAnimationFrame(tick);
    else { last = 0; frames = 0; spent = 0; release(); finish(); }
  }
  // framed: only the place of the picture changes (keyboard, panel). With reduced motion a small shift (the field grew by
  // a line) happens at once; a larger one fades in like everything else.
  function go(framed = false) {
    if (gone) return;
    if (tired && !raf && !reel && scene && !still && !reducedMotion) { startReel(); joint = reel.clock() + lead; }
    if (reel && !still) { plan_(); return; }
    if (reducedMotion) {
      const k = s.w / 2 / s.half, far = !framed || Math.abs(goal.u - s.u) * k > 30 || Math.abs(goal.v - s.v) * k > 30 || Math.abs(goal.half / s.half - 1) > 0.08;
      seen = roomy();
      jump();
      if (far) root.animate([{ opacity: 0.5 }, { opacity: 1 }], 240);
      finish();
      return;
    }
    if (!raf) { last = 0; raf = requestAnimationFrame(tick); }
  }
  function jump() {                              // final state at once
    KEYS.forEach((key) => { s[key] = goal[key]; speed[key] = 0; });
    turnAt = 0; kicks = []; s.wave.r = 0; aim();
    s.blur = goal.blur;
    if (phase === 'wait') phase = 'up';
    if (phase === 'drop') phase = 'down';
    names.forEach((n) => {
      const mine = picked && picked.name === n;
      s.tile[n] = { y: mine && phase === 'up' ? FLOAT : 0, vy: 0, q: 0, vq: 0, grey: picked && !mine && !blooming ? 1 : 0, on: wanted(n), flip: null };
      s.edge[n] = mine ? 1 : 0;
    });
    if (bubble) {
      if (picked) { said = picked.id; bubble.set(label, s.w); }
      bubbleK = picked ? 1 : 0;
    }
    s.moving = false;
    draw();
    release();
  }
  const settled = () => (raf || busyReel ? new Promise((ok) => waiting.push(ok)) : Promise.resolve());

  function react(id, text = '') {
    if (gone) return Promise.resolve();
    if (picked && picked.id === id) {            // same topic: no replay while its tile is up
      if (text !== label) { label = text; if (bubble && said === id) { bubble.set(label, s.w); go(); } }
      if (phase === 'drop' || phase === 'down') again();
      return settled();
    }
    const p = place(id);
    if (!p) return reset();
    finish();                                    // the older request is over
    wish();
    const same = picked && picked.name === p.name && phase === 'up';
    picked = { id, ...p }; label = String(text); blooming = false; turnAt = 0;
    goal.yaw = bestYaw(p);
    aim();
    const turning = Math.abs(goal.yaw - s.yaw) > 0.3, now = performance.now();
    phase = same ? 'up' : 'wait';
    riseAt = now + (turning ? 120 : 0);
    bubbleAt = now + (turning ? 430 : 160);
    if (swapOf(id)) bring(id);
    go();
    return settled();
  }
  // The tile was put down (and perhaps the colour is back), but the visitor goes on with the same topic.
  function again() {
    wish();
    const t = s.tile[picked.name];
    phase = 'up'; blooming = false; kicks = [];
    if (!t.flip) { t.vy += 70; t.vq += 1.5; ripple(performance.now(), -26); }
    aim();
    go();
  }
  // k 0..1: how far the words have come. The more is written, the more the rest goes out of focus.
  function typed(k) {
    if (reel && k < 1) k = Math.round(k * 3) / 3;      // a movement for each third, not for each letter
    if (gone || reducedMotion || k === level) return;
    wish();
    level = k;
    aim();
    if (goal.blur !== s.blur) go();
  }
  function land() {
    if (gone || !picked || (phase !== 'up' && phase !== 'wait')) return;
    wish();
    phase = 'drop';
    go();
  }
  function bloom() {
    if (gone || !picked || blooming) return;
    wish();
    blooming = true;
    if (phase !== 'down') phase = 'drop';
    if (!s.wave.r) Object.assign(s.wave, { x: picked.x, z: picked.z, r: 1 });
    const now = performance.now();
    names.forEach((n) => {                       // each tile hops as the colour reaches it
      const [x, z] = plan.tiles[n].pos;
      kicks.push({ at: now + Math.hypot(x - picked.x, z - picked.z) / WAVE * 1000, n, vy: 34, vq: 0.7 });
    });
    go();
  }
  function reset() {
    if (gone || (!picked && !raf && !busyReel && goal.yaw === 0)) return Promise.resolve();
    finish();
    wish();
    if (picked) turnAt = performance.now() + 160;  // first the tile folds back, then the town turns
    picked = null; label = ''; phase = ''; blooming = false; kicks = [];
    // Start view by the shortest way.
    const full = QUARTER * 4, turns = Math.round(s.yaw / full) * full;
    s.yaw -= turns; goal.yaw = 0;
    aim();
    go();
    return settled();
  }

  function setPadding(p = {}) {
    wish();
    Object.assign(free, { top: 0, right: 0, bottom: 0, left: 0 }, p);
    aim();
    arrive();
    go(true);
  }

  // The container changes height (keyboard, panel): keep the picture in place, then glide to the new framing.
  const watch = new ResizeObserver(() => {
    const { w, h } = size();
    if (gone || (w === s.w && h === s.h) || h < 40) return;
    wish();
    const scale = s.w / 2 / s.half;
    s.half *= w / s.w;
    s.v += (s.h - h) / 2 / scale;
    s.w = w; s.h = h;
    if (bubble && said) bubble.set(label || '', w);
    aim();
    arrive();
    if (!reducedMotion && !reel) { s.moving = true; draw(); }
    go(true);
  });

  // Phones may drop WebGL in the background: show the still pictures until it returns.
  if (scene) {
    scene.canvas.addEventListener('webglcontextlost', async (e) => {
      if (gone) return;
      e.preventDefault();
      const spare = await createStill(root, base, plan).catch(() => null);
      if (gone || !spare) return;
      still = spare; scene.canvas.style.visibility = 'hidden'; reel?.hide(true); clearTimeout(pump); tape = []; busyReel = false;
      draw();
    });
    scene.canvas.addEventListener('webglcontextrestored', () => {
      if (gone) return;
      if (still) { still.dispose(); still = null; }
      if (reel) { reel.hide(false); wish(); go(); return; }
      scene.canvas.style.visibility = '';
      draw();
    });
  }

  aim();
  jump();
  if (tired && scene && !reducedMotion) startReel();
  watch.observe(root);
  root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reducedMotion ? 250 : 450, easing: 'ease-out' });   // the town does not pop in

  // Fetch the replacement tiles one at a time while nothing moves; a chosen one does not wait for its turn.
  const later = window.requestIdleCallback ? (f) => requestIdleCallback(f, { timeout: 2000 }) : (f) => setTimeout(f, 200);
  const queue = [...new Set(Object.values(list).map((it) => it.tile))].filter((tile) => !own(tile));
  const next = async () => {
    if (gone || !queue.length) return;
    if (!raf) await fetchTile(queue.shift()).catch(() => {});
    setTimeout(() => later(next), 120);
  };
  later(next);

  return {
    react, typed, land, bloom, reset, setPadding,
    anchor(id, at) {
      const p = place(id || (picked && picked.id));
      if (!p) return null;
      return where(p, at === 'front', reel && !still ? final() : s);
    },
    anchorTile(name, at) {
      const p = cell(name);
      return p && where(p, at === 'front', reel && !still ? final() : s);
    },
    // Only while the movement is worked out ahead: where the topic's tile stands at which time of document.timeline,
    // [{ t, front, top }] from now on as far as it is known, and ms per picture. Otherwise null.
    path(id) {
      const p = reel && !still && tape.length && place(id);
      if (!p) return null;
      const now = seenAt(reel.clock() - beat).t, k = goal.half;
      return { beat, list: tape.filter((f) => f.t >= now).map(({ t, snap }) => ({ t, front: where(p, true, snap.s), top: where(p, false, snap.s), zoom: k / snap.s.half })) };
    },
    dispose() {
      if (gone) return;
      gone = true;
      cancelAnimationFrame(raf);
      watch.disconnect();
      if (scene) scene.dispose();
      if (still) still.dispose();
      root.remove();
      finish();
    },
  };
}
