import type { MapModel } from "./graph";
import type { Layout, Vec3 } from "./layout";
import {
  BLUR_FS, CLOUD_FS, CLOUD_VS, FINISH_FS, FULLSCREEN_VS, LINK_FS, LINK_SEGMENTS, LINK_VS, NOTE_FS, NOTE_VS, SPACE_FS,
} from "./shaders";

export type Focus = { kind: "note" | "group"; index: number } | { kind: "adrift" } | null;

/** Space kept clear for panels, in CSS pixels. */
export type Inset = { left: number; right: number; bottom: number };

type Options = {
  reducedMotion: boolean;
  onPick: (focus: Focus) => void;
};

const PALETTE = ["#5ce1ff", "#ff5da2", "#b6ff4d", "#a487ff", "#ffd23f", "#3dffb0", "#ff7a59", "#7fa8ff"];
const ADRIFT_COLOR = "#d9b9a0";
const TILT = 0.42;
const DISC_NORMAL: Vec3 = [Math.sin(TILT) * 0.35, Math.cos(TILT), -Math.sin(TILT)];
const FONT = "Oxanium, ui-monospace, monospace";

export const groupColor = (index: number) => (index < 0 ? ADRIFT_COLOR : PALETTE[index % PALETTE.length]);

const rgb = (hex: string): Vec3 => {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255].map((c) => c ** 1.8) as Vec3;
};
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

type Program = { id: WebGLProgram; at: (name: string) => WebGLUniformLocation | null };
type Target = { fbo: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number };
type Rect = { x: number; y: number; w: number; h: number };

/** Draws the note map and handles pointer input. Throws if WebGL2 is not available. */
export class Scene {
  private canvas: HTMLCanvasElement;
  private overlay: HTMLCanvasElement;
  private model: MapModel;
  private layout: Layout;
  private options: Options;
  private gl: WebGL2RenderingContext;
  private ink: CanvasRenderingContext2D;
  private programs: Record<"space" | "cloud" | "link" | "note" | "blur" | "finish", Program>;
  private vao: Record<"empty" | "cloud" | "link" | "note", WebGLVertexArrayObject>;
  private buffers: Record<"notePos" | "noteState" | "linkLight" | "cloudLight", WebGLBuffer>;
  private targets: { scene: Target; a: Target; b: Target } | null = null;
  private halfFloat: boolean;

  private positions: Float32Array;
  private noteState: Float32Array;
  private noteSize: Float32Array;
  private linkLight: Float32Array;
  private cloudLight: Float32Array;
  private discX = unit(cross(DISC_NORMAL, [0, 0, 1]));
  private discZ = cross(this.discX, DISC_NORMAL);

  private view = { target: [0, 0, 0] as Vec3, yaw: 0.5, pitch: 1.2, dist: 400 };
  private goal = { target: [0, 0, 0] as Vec3, yaw: 0.2, pitch: 0.42, dist: 60 };
  private shift = [0, 0];
  private inset: Inset = { left: 0, right: 0, bottom: 0 };
  private cam = { pos: [0, 0, 0] as Vec3, right: [1, 0, 0] as Vec3, up: [0, 1, 0] as Vec3, fwd: [0, 0, -1] as Vec3 };

  private focus: Focus = null;
  private hover = -1;
  private near = new Set<number>();
  private groupHits: (Rect & { index: number })[] = [];
  private pointers = new Map<number, { x: number; y: number }>();
  private travelled = 0;
  private lastTouch = -1e9;
  private discLight = 1;

  private width = 1;
  private height = 1;
  private dpr = 1;
  private quality = 1;
  private slow = 0;
  private frame = 0;
  private last = 0;
  private time = 0;
  private stop = new AbortController();
  private resizer: ResizeObserver;

  constructor(
    canvas: HTMLCanvasElement,
    overlay: HTMLCanvasElement,
    model: MapModel,
    layout: Layout,
    options: Options,
  ) {
    this.canvas = canvas;
    this.overlay = overlay;
    this.model = model;
    this.layout = layout;
    this.options = options;
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
    const ink = overlay.getContext("2d");
    if (!gl || !ink) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.ink = ink;
    this.halfFloat = !!(gl.getExtension("EXT_color_buffer_float") ?? gl.getExtension("EXT_color_buffer_half_float"));
    this.programs = {
      space: this.program(FULLSCREEN_VS, SPACE_FS),
      cloud: this.program(CLOUD_VS, CLOUD_FS),
      link: this.program(LINK_VS, LINK_FS),
      note: this.program(NOTE_VS, NOTE_FS),
      blur: this.program(FULLSCREEN_VS, BLUR_FS),
      finish: this.program(FULLSCREEN_VS, FINISH_FS),
    };

    const n = model.nodes.length;
    this.positions = layout.positions.slice();
    this.noteState = new Float32Array(n * 2);
    this.noteSize = Float32Array.from(model.nodes, (node) => 0.09 + 0.045 * Math.sqrt(node.near.length));
    this.linkLight = new Float32Array(model.edges.length);
    this.cloudLight = new Float32Array(model.groups.length);
    this.buffers = {
      notePos: gl.createBuffer(), noteState: gl.createBuffer(), linkLight: gl.createBuffer(), cloudLight: gl.createBuffer(),
    };
    this.vao = this.upload();

    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(canvas);
    this.resize();
    this.goal.dist = this.overviewDistance();
    this.goal.pitch = this.overviewPitch();
    if (options.reducedMotion) this.jump();
    else this.view.dist = this.goal.dist * 3.2;
    this.listen();
    this.frame = requestAnimationFrame(this.tick);
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.stop.abort();
    this.resizer.disconnect();
  }

  setInset(inset: Inset) {
    this.inset = inset;
  }

  /** Flies to a note or a group, or back out to the whole map. */
  setFocus(focus: Focus) {
    this.focus = focus;
    this.near = new Set(focus?.kind === "note" ? this.model.nodes[focus.index].near : []);
    const g = this.goal;
    if (!focus || focus.kind === "adrift") {
      g.target = [0, 0, 0];
      g.pitch = focus ? 0.5 : this.overviewPitch();
      g.dist = focus ? this.fit(10.5) : this.overviewDistance();
    } else {
      const group = focus.kind === "group" ? focus.index : this.model.nodes[focus.index].group;
      const at = focus.kind === "group" ? this.layout.centres[group] : this.noteAt(focus.index);
      g.target = [...at];
      // Stand outside the target and look in, so the hole is in the background.
      const yaw = Math.atan2(at[0], at[2]) + 0.38;
      g.yaw = yaw + Math.round((this.view.yaw - yaw) / (Math.PI * 2)) * Math.PI * 2;
      g.pitch = 0.24;
      const radius = group < 0 ? 2.4 : this.layout.radii[group];
      g.dist = this.fit(focus.kind === "group" ? radius * 1.35 : Math.max(2.4, radius * 0.95));
    }
    if (this.options.reducedMotion) this.jump();
  }

  // --- setup ---

  private program(vs: string, fs: string): Program {
    const gl = this.gl;
    const id = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(id, shader);
    }
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) {
      const logs = gl.getAttachedShaders(id)?.map((s) => gl.getShaderInfoLog(s)).join("\n");
      throw new Error(`Map shader failed: ${gl.getProgramInfoLog(id)}\n${logs}`);
    }
    const cache = new Map<string, WebGLUniformLocation | null>();
    return {
      id,
      at: (name) => {
        if (!cache.has(name)) cache.set(name, gl.getUniformLocation(id, name));
        return cache.get(name)!;
      },
    };
  }

  private upload() {
    const { gl, model, layout } = this;
    /** Per-instance attributes, packed in one buffer: sizes[i] floats at location first + i. */
    const attributes = (buffer: WebGLBuffer, data: Float32Array | null, first: number, sizes: number[]) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      if (data) gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const stride = sizes.reduce((a, b) => a + b) * 4;
      let offset = 0;
      sizes.forEach((size, i) => {
        gl.enableVertexAttribArray(first + i);
        gl.vertexAttribPointer(first + i, size, gl.FLOAT, false, stride, offset);
        gl.vertexAttribDivisor(first + i, 1);
        offset += size * 4;
      });
    };
    const colors = model.nodes.map((n) => rgb(groupColor(n.group)));

    const note = gl.createVertexArray();
    gl.bindVertexArray(note);
    attributes(this.buffers.notePos, null, 0, [3]);
    attributes(this.buffers.noteState, null, 1, [2]);
    attributes(
      gl.createBuffer(),
      new Float32Array(
        model.nodes.flatMap((n, i) => [
          ...colors[i], this.noteSize[i], (i * 0.618) % 1, clamp((n.near.length - 2) / 6, 0, 1),
        ]),
      ),
      2,
      [4, 2],
    );

    const link = gl.createVertexArray();
    gl.bindVertexArray(link);
    attributes(
      gl.createBuffer(),
      new Float32Array(
        model.edges.flatMap(({ a, b, mention }, i) => {
          const p = this.noteAt(a);
          const q = this.noteAt(b);
          const length = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
          const same = model.nodes[a].group === model.nodes[b].group;
          const lift = length * (same ? 0.12 : 0.3);
          const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2 + lift, (p[2] + q[2]) / 2];
          return [...p, ...mid, ...q, ...colors[a], ...colors[b], (i * 0.618) % 1, mention ? 1 : 0];
        }),
      ),
      0,
      [3, 3, 3, 3, 3, 2],
    );
    attributes(this.buffers.linkLight, null, 6, [1]);

    const cloud = gl.createVertexArray();
    gl.bindVertexArray(cloud);
    attributes(
      gl.createBuffer(),
      new Float32Array(
        layout.centres.flatMap((c, i) => [...c, layout.radii[i], ...rgb(groupColor(i)), i * 0.37 + 0.1]),
      ),
      0,
      [4, 4],
    );
    attributes(this.buffers.cloudLight, null, 2, [1]);
    gl.bindVertexArray(null);
    return { empty: gl.createVertexArray(), cloud, link, note };
  }

  private target(w: number, h: number): Target {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.halfFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, gl.LINEAR);
    for (const f of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, f, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { fbo, tex, w, h };
  }

  private resize() {
    const { gl, canvas, overlay } = this;
    this.width = canvas.clientWidth || 1;
    this.height = canvas.clientHeight || 1;
    const screenDpr = Math.min(window.devicePixelRatio || 1, 3);
    overlay.width = Math.round(this.width * screenDpr);
    overlay.height = Math.round(this.height * screenDpr);
    this.ink.setTransform(screenDpr, 0, 0, screenDpr, 0, 0);

    this.dpr = Math.min(screenDpr, 1.75) * this.quality;
    const w = Math.max(1, Math.round(this.width * this.dpr));
    const h = Math.max(1, Math.round(this.height * this.dpr));
    if (this.targets?.scene.w === w && this.targets.scene.h === h) return;
    canvas.width = w;
    canvas.height = h;
    for (const t of Object.values(this.targets ?? {})) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    const qw = Math.max(1, w >> 2);
    const qh = Math.max(1, h >> 2);
    this.targets = { scene: this.target(w, h), a: this.target(qw, qh), b: this.target(qw, qh) };
    if (!this.focus) this.goal.dist = this.overviewDistance();
  }

  // --- camera ---

  private get aspect() {
    return this.width / this.height;
  }
  private get focal() {
    return this.aspect < 1 ? 1.5 : 1.8;
  }
  /** Distance at which a ball of this radius fills the part of the screen that panels leave free. */
  private fit(radius: number) {
    const w = clamp((this.width - this.inset.left - this.inset.right) / this.height, 0.2, 10);
    const h = clamp((this.height - this.inset.bottom) / this.height, 0.35, 1);
    return (radius * this.focal) / Math.min(w, h);
  }
  private overviewDistance() {
    const free = (this.width - this.inset.left) / this.height;
    // The map is a flat disc seen at an angle: wide screens can come closer.
    const r = this.layout.extent;
    return this.focal * Math.max((r * 1.02) / free, r * 0.72);
  }
  private overviewPitch() {
    return this.aspect < 1 ? 0.95 : 0.42;
  }
  private jump() {
    this.view = { ...this.goal, target: [...this.goal.target] };
  }
  private noteAt(i: number): Vec3 {
    return [this.positions[i * 3], this.positions[i * 3 + 1], this.positions[i * 3 + 2]];
  }

  private moveCamera(dt: number) {
    const { view, goal, cam } = this;
    const still = this.options.reducedMotion;
    if (!still && !this.focus && this.pointers.size === 0 && this.last - this.lastTouch > 2500) goal.yaw += dt * 0.03;
    // Adrift notes keep moving, so follow the one in focus.
    if (this.focus?.kind === "note" && this.model.nodes[this.focus.index].group < 0) goal.target = this.noteAt(this.focus.index);
    const k = still ? 1 : 1 - Math.exp(-dt * 2.6);
    const turn = still ? 1 : 1 - Math.exp(-dt * (this.pointers.size ? 16 : 3.2));
    for (let d = 0; d < 3; d++) view.target[d] += (goal.target[d] - view.target[d]) * k;
    view.yaw += (goal.yaw - view.yaw) * turn;
    view.pitch += (goal.pitch - view.pitch) * turn;
    view.dist *= (goal.dist / view.dist) ** (this.pointers.size ? turn : k);
    this.shift[0] += ((this.inset.left - this.inset.right) / this.width - this.shift[0]) * k;
    this.shift[1] += (this.inset.bottom / this.height - this.shift[1]) * k;

    const cp = Math.cos(view.pitch);
    const out: Vec3 = [cp * Math.sin(view.yaw), Math.sin(view.pitch), cp * Math.cos(view.yaw)];
    cam.pos = [0, 1, 2].map((d) => view.target[d] + out[d] * view.dist) as Vec3;
    const r = Math.hypot(...cam.pos);
    if (r < 2.6) cam.pos = cam.pos.map((v) => (v * 2.6) / (r || 1)) as Vec3;
    cam.fwd = [-out[0], -out[1], -out[2]];
    cam.right = unit(cross(cam.fwd, [0, 1, 0]));
    cam.up = cross(cam.right, cam.fwd);
  }

  /** World to CSS pixels; null when behind the camera. */
  private toScreen(p: Vec3) {
    const { cam, width, height, focal, aspect, shift } = this;
    const v: Vec3 = [p[0] - cam.pos[0], p[1] - cam.pos[1], p[2] - cam.pos[2]];
    const z = dot(v, cam.fwd);
    if (z < 0.2) return null;
    const x = (dot(v, cam.right) / z) * (focal / aspect) + shift[0];
    const y = (dot(v, cam.up) / z) * focal + shift[1];
    return { x: (x * 0.5 + 0.5) * width, y: (0.5 - y * 0.5) * height, scale: (focal * height * 0.5) / z };
  }

  // --- frame ---

  private tick = (now: number) => {
    this.frame = requestAnimationFrame(this.tick);
    if (this.gl.isContextLost() || !this.targets) return;
    const ms = this.last ? now - this.last : 16;
    this.last = now;
    const dt = Math.min(ms, 60) / 1000;
    if (!this.options.reducedMotion) this.time += dt;

    // Drop the resolution when the device cannot keep up. Long gaps are tab switches.
    if (ms < 400) this.slow = this.slow * 0.97 + (ms > 30 ? 0.03 : 0);
    if (this.slow > 0.6 && this.quality > 0.45) {
      this.quality *= 0.8;
      this.slow = 0;
      this.resize();
    }

    this.orbitAdrift();
    this.moveCamera(dt);
    this.relight(this.options.reducedMotion ? 1 : 1 - Math.exp(-dt * 6));
    this.draw();
    this.label();
  };

  private orbitAdrift() {
    const { positions, layout, model, discX, discZ, time } = this;
    for (const i of model.adrift) {
      const x = layout.positions[i * 3];
      const y = layout.positions[i * 3 + 1];
      const z = layout.positions[i * 3 + 2];
      const r = Math.hypot(x, z);
      const a = Math.atan2(z, x) - (time * 1.1) / (r * Math.sqrt(r));
      const c = Math.cos(a) * r;
      const s = Math.sin(a) * r;
      for (let d = 0; d < 3; d++) positions[i * 3 + d] = discX[d] * c + discZ[d] * s + DISC_NORMAL[d] * y;
    }
  }

  /** Fades everything that is not part of the focus. */
  private relight(k: number) {
    this.discLight += ((this.focus ? 0.4 : 1) - this.discLight) * k;
    const { model, focus, near, noteState, linkLight, cloudLight } = this;
    const chosen = focus?.kind === "note" ? focus.index : -1;
    const group = focus?.kind === "group" ? focus.index : chosen >= 0 ? model.nodes[chosen].group : -2;
    model.nodes.forEach((n, i) => {
      let light = 1;
      if (chosen >= 0) light = i === chosen ? 1.5 : near.has(i) ? 1.25 : n.group === group ? 0.32 : 0.14;
      else if (focus?.kind === "group") light = n.group === group ? 1.2 : 0.16;
      else if (focus) light = n.group < 0 ? 1.4 : 0.16;
      if (i === this.hover) light = Math.max(light, 1.5);
      noteState[i * 2] += (light - noteState[i * 2]) * k;
      noteState[i * 2 + 1] = i === chosen ? 1 : 0;
    });
    model.edges.forEach(({ a, b }, i) => {
      let light = 0.6;
      if (chosen >= 0) light = a === chosen || b === chosen ? 1.5 : 0.08;
      else if (focus?.kind === "group") {
        const inside = Number(model.nodes[a].group === group) + Number(model.nodes[b].group === group);
        light = [0.05, 0.4, 0.95][inside];
      } else if (focus) light = 0.06;
      linkLight[i] += (light - linkLight[i]) * k;
    });
    model.groups.forEach((_, i) => {
      const light = !focus ? 1 : i === group ? 0.8 : 0.2;
      cloudLight[i] += (light - cloudLight[i]) * k;
    });
  }

  private use(p: Program, w: number, h: number) {
    const { gl, cam } = this;
    gl.useProgram(p.id);
    gl.uniform3fv(p.at("uCam"), cam.pos);
    gl.uniform3fv(p.at("uRight"), cam.right);
    gl.uniform3fv(p.at("uUp"), cam.up);
    gl.uniform3fv(p.at("uFwd"), cam.fwd);
    gl.uniform1f(p.at("uFoc"), this.focal);
    gl.uniform1f(p.at("uAspect"), this.aspect);
    gl.uniform1f(p.at("uTime"), this.time);
    gl.uniform1f(p.at("uPx"), this.dpr);
    gl.uniform2f(p.at("uShift"), this.shift[0], this.shift[1]);
    gl.uniform2f(p.at("uRes"), w, h);
  }

  private draw() {
    const { gl, programs, vao, buffers, model } = this;
    const { scene, a, b } = this.targets!;
    const stream = (buffer: WebGLBuffer, data: Float32Array) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    };
    stream(buffers.notePos, this.positions);
    stream(buffers.noteState, this.noteState);
    stream(buffers.linkLight, this.linkLight);
    stream(buffers.cloudLight, this.cloudLight);

    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
    gl.viewport(0, 0, scene.w, scene.h);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(vao.empty);
    this.use(programs.space, scene.w, scene.h);
    gl.uniform3fv(programs.space.at("uDiscN"), DISC_NORMAL);
    gl.uniform1f(programs.space.at("uDiscLight"), this.discLight);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const instances = (p: Program, v: WebGLVertexArrayObject, vertices: number, count: number) => {
      if (!count) return;
      this.use(p, scene.w, scene.h);
      gl.bindVertexArray(v);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, vertices, count);
    };
    instances(programs.cloud, vao.cloud, 4, model.groups.length);
    instances(programs.link, vao.link, (LINK_SEGMENTS + 1) * 2, model.edges.length);
    instances(programs.note, vao.note, 4, model.nodes.length);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(vao.empty);

    gl.useProgram(programs.blur.id);
    gl.viewport(0, 0, a.w, a.h);
    const blur = (from: Target, to: Target, x: number, y: number, cut: number) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
      gl.bindTexture(gl.TEXTURE_2D, from.tex);
      gl.uniform2f(programs.blur.at("uStep"), x / a.w, y / a.h);
      gl.uniform1f(programs.blur.at("uCut"), cut);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    gl.activeTexture(gl.TEXTURE0);
    blur(scene, a, 1, 0, 0.35);
    blur(a, b, 0, 1, 0);
    blur(b, a, 2.2, 0, 0);
    blur(a, b, 0, 2.2, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, scene.w, scene.h);
    gl.useProgram(programs.finish.id);
    gl.bindTexture(gl.TEXTURE_2D, scene.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, b.tex);
    gl.uniform1i(programs.finish.at("uTex"), 0);
    gl.uniform1i(programs.finish.at("uBloom"), 1);
    gl.uniform1f(programs.finish.at("uTime"), this.time);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Names, on a 2D canvas over the scene. A name that would cover another is left out. */
  private label() {
    const { ink, model, layout, focus, width, height } = this;
    ink.clearRect(0, 0, width, height);
    const taken: Rect[] = [];
    const free = (r: Rect) =>
      r.x > 4 && r.x + r.w < width - 4 && r.y > 4 && r.y + r.h < height - 4 &&
      !taken.some((t) => r.x < t.x + t.w && r.x + r.w > t.x && r.y < t.y + t.h && r.y + r.h > t.y);
    ink.textBaseline = "middle";
    ink.shadowColor = "rgba(3,4,8,.95)";

    const note = (i: number, alpha: number, force = false) => {
      const at = this.toScreen(this.noteAt(i));
      if (!at) return;
      const title = shorten(model.nodes[i].title, i === this.hover || force ? 60 : 30);
      ink.font = `${force ? 600 : 400} ${force ? 15 : 12.5}px ${FONT}`;
      const gap = clamp(this.noteSize[i] * at.scale, 2.2, 15) * (force ? 4.2 : 1.6) + 5;
      const w = ink.measureText(title).width;
      let x = at.x + gap;
      if (x + w > width - 6) x = at.x - gap - w;
      const rect = { x: x - 3, y: at.y - 9, w: w + 6, h: 18 };
      if (!free(rect)) return;
      taken.push(rect);
      ink.shadowBlur = 5;
      ink.fillStyle = `rgba(244,238,232,${alpha})`;
      ink.fillText(title, x, at.y);
      // The second pass thickens the dark edge, so names stay legible over bright clouds.
      ink.fillText(title, x, at.y);
    };

    const chosen = focus?.kind === "note" ? focus.index : -1;
    if (chosen >= 0) note(chosen, 1, true);
    if (this.hover >= 0 && this.hover !== chosen) note(this.hover, 1);
    for (const i of this.near) note(i, 0.92);

    this.groupHits = [];
    model.groups.forEach((g, i) => {
      const lit = !focus || (focus.kind === "group" && focus.index === i);
      if (chosen >= 0 || focus?.kind === "adrift") return;
      const c = layout.centres[i];
      const at = this.toScreen([c[0], c[1] + layout.radii[i] * 1.12, c[2]]);
      if (!at) return;
      const name = shorten(g.name, 28);
      ink.font = `600 15px ${FONT}`;
      const w = ink.measureText(name).width;
      const count = String(g.members.length);
      ink.font = `400 13px ${FONT}`;
      const full = w + 8 + ink.measureText(count).width;
      if (at.x < 0 || at.x > width) return;
      // With many groups, name the small ones only when they are close.
      if (i >= 12 && layout.radii[i] * at.scale < 60) return;
      // Slide a name that would run off the side back onto the screen.
      at.x = clamp(at.x, full / 2 + 12, width - full / 2 - 12);
      const rect = { x: at.x - full / 2 - 6, y: at.y - 22, w: full + 12, h: 24 };
      if (!free(rect)) return;
      taken.push(rect);
      this.groupHits.push({ ...rect, index: i });
      ink.globalAlpha = lit ? 1 : 0.35;
      ink.shadowBlur = 6;
      ink.fillStyle = groupColor(i);
      ink.fillText(count, at.x - full / 2 + w + 8, at.y - 9);
      ink.font = `600 15px ${FONT}`;
      ink.fillText(name, at.x - full / 2, at.y - 9);
      ink.shadowBlur = 0;
      ink.fillRect(at.x - full / 2, at.y + 1, full, 1);
      ink.globalAlpha = 1;
    });

    if (chosen >= 0) return;
    const shown = focus?.kind === "group" ? [model.groups[focus.index]] : focus ? [] : model.groups;
    for (const g of shown) {
      for (const i of g.members.slice(0, focus ? 40 : 4)) {
        const at = this.toScreen(this.noteAt(i));
        if (at && (focus || at.scale > 26)) note(i, 0.78);
      }
    }
    if (focus?.kind === "adrift") for (const i of model.adrift.slice(0, 60)) note(i, 0.85);
  }

  // --- input ---

  private pick(x: number, y: number): Focus {
    const i = this.noteNear(x, y, 24);
    if (i >= 0) return { kind: "note", index: i };
    const hit = this.groupHits.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y - 6 && y <= r.y + r.h + 6);
    return hit ? { kind: "group", index: hit.index } : null;
  }

  private noteNear(x: number, y: number, reach: number) {
    let best = -1;
    let bestDistance = reach;
    for (let i = 0; i < this.model.nodes.length; i++) {
      const at = this.toScreen(this.noteAt(i));
      if (!at) continue;
      const d = Math.hypot(at.x - x, at.y - y);
      if (d < bestDistance) {
        bestDistance = d;
        best = i;
      }
    }
    return best;
  }

  private zoom(factor: number) {
    this.goal.dist = clamp(this.goal.dist * factor, this.focus ? 3 : 7, this.layout.extent * 8);
  }

  private listen() {
    const { canvas, pointers, goal } = this;
    const signal = this.stop.signal;
    const at = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    canvas.addEventListener("pointerdown", (e) => {
      if (pointers.size === 0) this.travelled = 0;
      else this.travelled = Infinity;
      pointers.set(e.pointerId, at(e));
      canvas.setPointerCapture(e.pointerId);
    }, { signal });
    canvas.addEventListener("pointermove", (e) => {
      const p = at(e);
      const was = pointers.get(e.pointerId);
      if (!was) {
        if (e.pointerType === "mouse") {
          this.hover = this.noteNear(p.x, p.y, 16);
          canvas.style.cursor = this.pick(p.x, p.y) ? "pointer" : "grab";
        }
        return;
      }
      this.lastTouch = this.last;
      if (pointers.size === 1) {
        this.travelled += Math.hypot(p.x - was.x, p.y - was.y);
        if (this.travelled > 6) {
          goal.yaw -= (p.x - was.x) * 0.006;
          goal.pitch = clamp(goal.pitch + (p.y - was.y) * 0.005, -1.4, 1.4);
        }
      } else {
        const other = [...pointers].find(([id]) => id !== e.pointerId)![1];
        const before = Math.hypot(was.x - other.x, was.y - other.y);
        const after = Math.hypot(p.x - other.x, p.y - other.y);
        if (before > 0 && after > 0) this.zoom(before / after);
      }
      pointers.set(e.pointerId, p);
    }, { signal });
    canvas.addEventListener("pointerup", (e) => {
      const p = at(e);
      pointers.delete(e.pointerId);
      this.lastTouch = this.last;
      if (pointers.size === 0 && this.travelled <= 6) this.options.onPick(this.pick(p.x, p.y));
    }, { signal });
    canvas.addEventListener("pointercancel", (e) => pointers.delete(e.pointerId), { signal });
    canvas.addEventListener("pointerleave", () => (this.hover = -1), { signal });
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.lastTouch = this.last;
      this.zoom(Math.exp(clamp(e.deltaY, -120, 120) * 0.0016));
    }, { passive: false, signal });
  }
}

const shorten = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
