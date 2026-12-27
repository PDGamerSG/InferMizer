// Light behind slanted, fluted glass. A cut in the glass lets the light through: the mulberry
// pane is the current model, and the pane that slides away is the saving. Decoration only, so
// every page also works without WebGL. Uses no library.
const InferGlass = (() => {
  const vertex = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
  const fragment = `
precision highp float;
uniform vec2 size; uniform float time, open, cut, rise; uniform vec2 pointer;
const float SLANT = .244;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + 1.), f.x), f.y);
}
vec3 dusk(float t) {
  vec3 night = vec3(.106, .059, .125), plum = vec3(.29, .11, .27), rose = vec3(.80, .38, .50), peach = vec3(.965, .757, .651), white = vec3(1., .965, .94);
  vec3 c = mix(night, plum, smoothstep(0., .3, t));
  c = mix(c, rose, smoothstep(.24, .58, t));
  c = mix(c, peach, smoothstep(.52, .82, t));
  return mix(c, white, smoothstep(.8, 1.1, t));
}
vec3 sky(float t) {
  vec3 night = vec3(.106, .067, .165), deep = vec3(.17, .20, .45), blue = vec3(.36, .57, .93), pale = vec3(.74, .85, 1.), white = vec3(.97, .98, 1.);
  vec3 c = mix(night, deep, smoothstep(0., .3, t));
  c = mix(c, blue, smoothstep(.22, .58, t));
  c = mix(c, pale, smoothstep(.52, .85, t));
  return mix(c, white, smoothstep(.85, 1.15, t));
}

void main() {
  vec2 uv = gl_FragCoord.xy / size;
  float aspect = size.x / size.y;
  float x = uv.x * aspect, edge = cut * aspect;
  float along = x - (uv.y - .3) * SLANT;               // Position across the slant.
  float gap = open * .035 * max(aspect, 1.), side = step(edge, along);
  float shifted = along - side * gap * .5 + (1. - side) * gap * .5;

  // Each flute bends the light a little, so the glow breaks into slats.
  float flute = .052 * max(aspect, 1.), cell = fract(shifted / flute);
  float bend = (cell - .5);
  float seen = along + bend * flute * 2.6 + (pointer.x - .5) * .06 * (uv.y - .2);
  float distance = abs(seen - edge);

  float drift = noise(vec2(along * 1.3 + time * .05, uv.y * 1.6 - time * .07));
  float height = exp(-max(uv.y - rise, 0.) * (3.1 - drift));
  float glow = exp(-distance * (2.5 - .55 * open)) * height * (.55 + .5 * open) + .2 * exp(-uv.y * 4.) * drift;
  glow *= .86 + .28 * drift;
  glow += (cell - .5) * .11 * glow;

  vec3 color = mix(dusk(glow), sky(glow), side);
  // A thin highlight on one side of each flute, and a soft shade on the other.
  color += smoothstep(.93, 1., cell) * (.03 + .3 * glow) * vec3(1., .93, .96);
  color *= 1. - smoothstep(.12, 0., cell) * .16;

  // The gap itself: bare light that fades with height.
  float inside = smoothstep(gap * .5, gap * .5 - .004, abs(along - edge)) * step(.0005, gap);
  color = mix(color, mix(vec3(.22, .1, .24), vec3(1., .98, .97), clamp(height * 1.35, 0., 1.)), inside * open);
  color += (hash(gl_FragCoord.xy + fract(time)) - .5) * .028;
  gl_FragColor = vec4(color, 1.);
}`;

  /**
   * Draws on `canvas` while it is on screen. Returns the values that a page may animate:
   * open (0 closed, 1 cut), cut (position from 0 to 1) and rise (height of the light),
   * or null without WebGL. With `still`, it draws only when draw() is called.
   */
  function start(canvas, { still = false, cut = .7, rise = 0 } = {}) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' });
    if (!gl) return null;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    const where = Object.fromEntries(['size', 'time', 'open', 'cut', 'rise', 'pointer'].map(name => [name, gl.getUniformLocation(program, name)]));

    const state = { open: still ? 1 : 0, cut, rise, draw }, pointer = [.5, .5], target = [.5, .5];
    let visible = false, frame = 0;
    function draw(now = 0) {
      for (const i of [0, 1]) pointer[i] += (target[i] - pointer[i]) * .05;
      gl.uniform2f(where.size, canvas.width, canvas.height);
      gl.uniform1f(where.time, now / 1000 % 1000);
      gl.uniform2f(where.pointer, ...pointer);
      for (const name of ['open', 'cut', 'rise']) gl.uniform1f(where[name], state[name]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    function loop(now) {
      draw(now);
      frame = visible && !still ? requestAnimationFrame(loop) : 0;
    }
    new ResizeObserver(() => {
      // The glow is soft, so a large canvas needs fewer pixels than the screen has.
      const scale = Math.min(devicePixelRatio, 2) * (canvas.clientWidth > 900 ? .75 : 1);
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * scale));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
      draw(performance.now());
    }).observe(canvas);
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && !frame) frame = requestAnimationFrame(loop);
    }).observe(canvas);
    if (!still) canvas.parentElement.addEventListener('pointermove', event => {
      const box = canvas.getBoundingClientRect();
      target[0] = (event.clientX - box.left) / box.width;
      target[1] = (event.clientY - box.top) / box.height;
    });
    canvas.addEventListener('webglcontextlost', () => { canvas.hidden = true; });
    return state;
  }

  return { start };
})();
