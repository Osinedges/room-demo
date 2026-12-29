// First-person walk round the gaming room. Plain WebGL2, no libraries. Metres, z up, light baked into the corners.
const $ = id => document.getElementById(id), canvas = $('view'), go = $('go'), menu = $('menu');
const isTouch = matchMedia('(pointer: coarse)').matches; if (isTouch) { document.body.classList.add('touch'); $('touchhelp').hidden = false; }
const gl = canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance' });
const fail = m => { go.textContent = m; go.disabled = true; };
const VS = `#version 300 es
layout(location=0) in vec3 p; layout(location=1) in vec4 c; layout(location=2) in vec2 u;
uniform mat4 vp; uniform vec3 pMin; uniform float pSpan; uniform vec2 uMin; uniform float uSpan; uniform float scale;
out vec3 col; out vec2 uv;
void main(){ gl_Position = vp * vec4(pMin + p * pSpan, 1.); col = c.rgb * c.rgb * scale; uv = uMin + u * uSpan; }`;
const FS = `#version 300 es
precision highp float; in vec3 col; in vec2 uv; out vec4 o; uniform sampler2D tex; uniform int mode; uniform float exposure;
float h(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
vec3 agx(vec3 v){
  v = mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104) * v;
  v = (clamp(log2(max(v, 1e-10)), -12.47393, 4.026069) + 12.47393) / 16.5;
  vec3 a = v*v, b = a*a; v = 15.5*b*a - 40.14*b*v + 31.96*b - 6.868*a*v + .4298*a + .1191*v - .00232;
  return clamp(mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116) * v, 0., 1.); }
void main(){ vec3 k = col; if (mode == 1) k *= texture(tex, uv).rgb;
  if (mode == 2) { float w = clamp(1. - 60. * length(fwidth(uv)), 0., 1.); k *= mix(1., .55 + .9 * (.6 * n(uv * 110.) + .4 * n(uv * 260.)), w); }
  o = vec4(agx(k * exposure), 1.); }`;

let meta, solid, groups = [], U = {}, dirty = true, playing = false, ready = false;
const me = { x: 0, y: 0, z: 0, vz: 0, eye: 1.62, yaw: Math.PI / 2, pitch: 0, duck: false, ground: true }, keys = new Set(), stick = { x: 0, y: 0 };
let ev = Math.min(5, Math.max(-1, parseFloat(localStorage.getItem('roomEv') ?? '1.75')));
if (Number.isNaN(ev)) ev = 1.75;
const STAND = 1.72, DUCK = 1.02, STEP = .10;

function program() {
  const p = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(x)); gl.attachShader(p, x); }
  gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
  gl.useProgram(p); for (const n of ['vp', 'pMin', 'pSpan', 'uMin', 'uSpan', 'scale', 'mode', 'exposure']) U[n] = gl.getUniformLocation(p, n);
}
const get = async f => { const r = await fetch('data/' + f); if (!r.ok) throw Error(f + ' ' + r.status); return r; };
async function texture(name) {
  const wood = name.startsWith('wood'), blob = await (await get(name + '.jpg')).blob(), opt = { imageOrientation: 'flipY', colorSpaceConversion: 'none' };
  if (isTouch && !wood) Object.assign(opt, { resizeWidth: 2048, resizeHeight: 2048, resizeQuality: 'high' });
  const im = await createImageBitmap(blob, opt), t = gl.createTexture(), T = gl.TEXTURE_2D; gl.bindTexture(T, t);
  gl.texImage2D(T, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, im); im.close(); gl.generateMipmap(T);
  gl.texParameteri(T, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); const w = wood ? gl.REPEAT : gl.CLAMP_TO_EDGE; gl.texParameteri(T, gl.TEXTURE_WRAP_S, w); gl.texParameteri(T, gl.TEXTURE_WRAP_T, w);
  if (!wood) gl.texParameterf(T, gl.TEXTURE_MAX_LOD, isTouch ? 2 : 3);      // smaller copies would bleed between neighbouring spines
  const a = gl.getExtension('EXT_texture_filter_anisotropic'); if (a) gl.texParameterf(T, a.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  return t;
}
async function load() {
  if (!gl) return fail('This browser has no WebGL2');
  program(); meta = await (await get('room.json')).json(); solid = new Uint8Array(await (await get('solid.bin')).arrayBuffer());
  const last = meta.groups.at(-1), total = last.indexOffset + last.indexCount * 4, bin = new Uint8Array(total), rd = (await get('room.bin.gz')).body.pipeThrough(new DecompressionStream('gzip')).getReader(); let at = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; bin.set(value, at); at += value.length; go.textContent = `Loading ${Math.round(70 * at / total)}%`; }
  if (at !== total) throw Error('room.bin is incomplete');
  let k = 0;
  for (const g of meta.groups) {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, bin.subarray(g.vertOffset, g.vertOffset + g.verts * 16), gl.STATIC_DRAW);
    for (const [i, n, t, o] of [[0, 3, gl.UNSIGNED_SHORT, 0], [1, 4, gl.UNSIGNED_BYTE, 8], [2, 2, gl.UNSIGNED_SHORT, 12]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, t, true, 16, o); }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, bin.subarray(g.indexOffset, g.indexOffset + g.indexCount * 4), gl.STATIC_DRAW); gl.bindVertexArray(null);
    const tx = /^(atlas|wood)/.test(g.name); groups.push({ ...g, vao, mode: tx ? 1 : g.name === 'carpet' ? 2 : 0, tex: tx ? await texture(g.name) : null }); go.textContent = `Loading ${70 + Math.round(30 * ++k / meta.groups.length)}%`;
  }
  [me.x, me.y] = meta.spawn; ready = true; go.disabled = false; go.textContent = 'Walk in'; go.focus(); requestAnimationFrame(frame);
}

// ---------- collision: a 3 cm grid already grown by the player's width
const hit = (ix, iy, iz) => { const [nx, ny, nz] = meta.solid.size; if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) return true; if (iz < 0 || iz >= nz) return false; const b = (iz * ny + iy) * nx + ix; return (solid[b >> 3] >> (b & 7)) & 1; };
const cell = (x, y) => [Math.floor((x - meta.solid.min[0]) / meta.solid.cell), Math.floor((y - meta.solid.min[1]) / meta.solid.cell)];
const clear = (x, y, z0, z1) => { const [i, j] = cell(x, y), C = meta.solid.cell; if (z1 > 2.47) return false; for (let k = Math.floor((z0 + 1e-4) / C); k < Math.ceil(z1 / C); k++) if (hit(i, j, k)) return false; return true; };
const floorAt = (x, y, z) => { const [i, j] = cell(x, y), C = meta.solid.cell; for (let k = Math.floor((z + STEP + 1e-4) / C) - 1; k >= 0; k--) if (hit(i, j, k)) return (k + 1) * C; return 0; };
const tall = () => me.duck ? DUCK : STAND;
function duck() { if (me.duck) { if (clear(me.x, me.y, me.z + STEP, me.z + STAND)) me.duck = false; } else me.duck = true; dirty = true; }
function jump() { if (me.ground) { me.vz = 3; me.ground = false; dirty = true; } }
function step(dt) {
  const on = k => keys.has(k) ? 1 : 0, t = 2.1 * dt; me.yaw += (on('ArrowLeft') - on('ArrowRight')) * t; look(0, (on('ArrowUp') - on('ArrowDown')) * t * .75);
  let f = on('KeyW') - on('KeyS') + stick.y, s = on('KeyD') - on('KeyA') + stick.x; const l = Math.hypot(f, s); if (l > 1) { f /= l; s /= l; }
  const v = (me.duck ? .9 : on('ShiftLeft') || on('ShiftRight') ? 2.8 : 1.6) * dt, c = Math.cos(me.yaw), q = Math.sin(me.yaw), dx = (f * c + s * q) * v, dy = (f * q - s * c) * v, before = [me.x, me.y, me.z, me.eye, me.yaw, me.pitch].join();
  const base = me.ground ? STEP : 0;
  if (dx && clear(me.x + dx, me.y, me.z + base, me.z + tall())) me.x += dx;
  if (dy && clear(me.x, me.y + dy, me.z + base, me.z + tall())) me.y += dy;
  const fl = floorAt(me.x, me.y, me.z - (me.ground ? 0 : STEP));
  if (me.ground && fl >= me.z - STEP) me.z = fl;
  else { me.ground = false; me.vz -= 9.81 * dt; const z = me.z + me.vz * dt; if (me.vz > 0 && !clear(me.x, me.y, z, z + tall())) me.vz = 0; else if (z <= fl && me.vz <= 0) { me.z = fl; me.vz = 0; me.ground = true; } else me.z = z; }
  me.eye += (tall() - .10 - me.eye) * (1 - Math.exp(-14 * dt)); if (Math.abs(tall() - .10 - me.eye) < .001) me.eye = tall() - .10;
  if (before !== [me.x, me.y, me.z, me.eye, me.yaw, me.pitch].join()) dirty = true;
}
function look(dx, dy) { me.yaw += dx; me.pitch = Math.max(-1.53, Math.min(1.53, me.pitch + dy)); if (dx || dy) dirty = true; }

// ---------- drawing, only when something changed
function matrix(asp) {
  const f = 1 / Math.tan((asp > 1 ? 68 : 80) * Math.PI / 360), N = .03, F = 14, cy = Math.cos(me.yaw), sy = Math.sin(me.yaw), cp = Math.cos(me.pitch), sp = Math.sin(me.pitch);
  const r = [sy, -cy, 0], u = [-cy * sp, -sy * sp, cp], d = [cy * cp, sy * cp, sp], e = [me.x, me.y, me.z + me.eye], dot = a => a[0] * e[0] + a[1] * e[1] + a[2] * e[2], a = (F + N) / (F - N), b = 2 * F * N / (F - N), sx = f / asp, m = [];
  for (let i = 0; i < 3; i++) m.push(sx * r[i], f * u[i], a * d[i], d[i]);
  m.push(-sx * dot(r), -f * dot(u), -a * dot(d) - b, -dot(d)); return m;
}
function draw() {
  const k = Math.min(devicePixelRatio || 1, isTouch ? 1.5 : 2), w = Math.round(canvas.clientWidth * k), h = Math.round(canvas.clientHeight * k); if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h); gl.enable(gl.DEPTH_TEST); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix4fv(U.vp, false, matrix(w / h)); gl.uniform3fv(U.pMin, meta.posMin); gl.uniform1f(U.pSpan, meta.posSpan); gl.uniform1f(U.scale, meta.scale); gl.uniform1f(U.exposure, 2 ** ev);
  for (const g of groups) { gl.uniform1i(U.mode, g.mode); gl.uniform2fv(U.uMin, g.uvMin); gl.uniform1f(U.uSpan, g.uvSpan); if (g.tex) gl.bindTexture(gl.TEXTURE_2D, g.tex); gl.bindVertexArray(g.vao); gl.drawElements(gl.TRIANGLES, g.indexCount, gl.UNSIGNED_INT, 0); }
  dirty = false;
}
let prev = 0;
function frame(t) { let dt = Math.min(.1, (t - prev) / 1000); prev = t; if (playing) while (dt > 0) { step(Math.min(dt, .008)); dt -= .008; } if (dirty) draw(); requestAnimationFrame(frame); }

// ---------- input
function play() { if (!ready) return; playing = true; menu.classList.add('hide'); if (!isTouch) try { canvas.requestPointerLock()?.catch?.(() => {}); } catch {} }
function pause() { playing = false; keys.clear(); stick.x = stick.y = 0; menu.classList.remove('hide'); go.textContent = 'Carry on'; }
go.onclick = play; canvas.addEventListener('click', () => { if (playing && !isTouch && !document.pointerLockElement) play(); });
document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement && playing && !isTouch) pause(); });
document.addEventListener('mousemove', e => { if (playing && (document.pointerLockElement || e.buttons & 1) && !isTouch) look(-e.movementX * .0022, -e.movementY * .0022); });
addEventListener('keydown', e => {
  if (!playing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/^(Arrow|Key[WASDC]$|Space$|Shift|Equal$|Minus$|Numpad(Add|Subtract)$)/.test(e.code)) e.preventDefault(); else { if (e.code === 'Escape') pause(); return; }
  if (!e.repeat) { if (e.code === 'KeyC') duck(); if (e.code === 'Space') jump(); }
  const b = { Equal: .25, NumpadAdd: .25, Minus: -.25, NumpadSubtract: -.25 }[e.code]; if (b) { ev = Math.min(5, Math.max(-1, ev + b)); localStorage.setItem('roomEv', ev); dirty = true; }
  keys.add(e.code);
});
addEventListener('keyup', e => keys.delete(e.code)); addEventListener('blur', () => keys.clear()); addEventListener('resize', () => dirty = true);
const fingers = new Map(), ring = $('stick');
canvas.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' || !playing) return; const walk = e.clientX < innerWidth / 2 && ![...fingers.values()].some(f => f.walk); fingers.set(e.pointerId, { walk, x: e.clientX, y: e.clientY }); canvas.setPointerCapture(e.pointerId); if (walk) { ring.style.left = e.clientX + 'px'; ring.style.top = e.clientY + 'px'; ring.style.display = 'block'; } });
canvas.addEventListener('pointermove', e => { const f = fingers.get(e.pointerId); if (!f) return; const dx = e.clientX - f.x, dy = e.clientY - f.y; if (f.walk) { const l = Math.max(52, Math.hypot(dx, dy)); stick.x = dx / l; stick.y = -dy / l; } else { look(-dx * .005, -dy * .005); f.x = e.clientX; f.y = e.clientY; } });
for (const n of ['pointerup', 'pointercancel']) canvas.addEventListener(n, e => { if (fingers.get(e.pointerId)?.walk) { stick.x = stick.y = 0; ring.style.display = 'none'; } fingers.delete(e.pointerId); });
$('jump').onpointerdown = jump; $('duck').onpointerdown = duck;
canvas.addEventListener('webglcontextlost', () => { ready = playing = false; menu.classList.remove('hide'); fail('Graphics stopped. Reload the page'); });
load().catch(e => { console.error(e); fail('Could not load: ' + e.message); });
if (new URLSearchParams(location.search).has('test')) window.room = { me, draw, step, play, clear, gl, isReady: () => ready, setEv: v => ev = v, error: () => go.textContent };
