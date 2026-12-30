/** GLSL for the note map. Everything is additive light on black; there is no depth buffer. */

const CAMERA = `
uniform vec3 uCam, uRight, uUp, uFwd;
uniform float uFoc, uAspect, uTime;
uniform vec2 uShift, uRes;
vec4 project(vec3 p) {
  vec3 v = p - uCam;
  float z = dot(v, uFwd);
  return vec4(dot(v, uRight) * uFoc / uAspect + uShift.x * z, dot(v, uUp) * uFoc + uShift.y * z, 0., z);
}
// 0 when the black hole is between the camera and p.
float unhidden(vec3 p) {
  vec3 d = p - uCam;
  float len = length(d);
  d /= len;
  float t = -dot(uCam, d);
  if (t < 0. || t > len) return 1.;
  return smoothstep(2., 2.8, length(uCam + d * t));
}
`;

const NOISE = `
float hash(vec3 p) {
  p = fract(p * vec3(.1031, .1030, .0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
    f.z);
}
float fbm(vec3 p) {
  float s = 0., a = .5;
  for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 7.1; a *= .5; }
  return s;
}
`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
`;

export const FULLSCREEN_VS = `${HEAD}
out vec2 vNdc;
void main() {
  vNdc = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2. - 1.;
  gl_Position = vec4(vNdc, 0., 1.);
}`;

/**
 * Stars, plus the black hole. Rays that pass near the hole are bent step by
 * step (Schwarzschild light paths, horizon radius 1), which is what lifts the
 * far side of the disc over the top and wraps the stars around it.
 */
export const SPACE_FS = `${HEAD}${CAMERA}${NOISE}
in vec2 vNdc;
out vec4 o;
uniform vec3 uDiscN;
uniform float uDiscLight;
const float REACH = 13.;

vec3 sky(vec3 d) {
  float dust = fbm(d * 2.6 + 3.);
  float lane = smoothstep(.35, .8, fbm(d * vec3(1.6, 5., 1.6) + 11.));
  vec3 c = vec3(.006, .008, .016) + vec3(.075, .035, .055) * dust * dust + vec3(.03, .055, .1) * lane * dust;
  for (int k = 0; k < 2; k++) {
    vec3 p = d * (k == 0 ? 46. : 90.);
    vec3 id = floor(p);
    float h = hash(id + float(k) * 71.);
    if (h > .9) {
      vec3 off = vec3(hash(id + 5.), hash(id + 9.), hash(id + 13.)) * .6 - .3;
      float s = smoothstep(.13, 0., length(fract(p) - .5 - off));
      float twinkle = .75 + .25 * sin(uTime * (1. + h * 2.) + h * 400.);
      c += s * s * twinkle * (h - .885) * 17. * mix(vec3(1., .78, .6), vec3(.7, .85, 1.), hash(id + 2.));
    }
  }
  return c;
}

vec4 disc(vec3 q, vec3 d) {
  float r = length(q);
  if (r < 2.3 || r > 6.5) return vec4(0.);
  vec3 e = q / r;
  float n = 0.;
  // Two overlapping phases hide the point where the swirl restarts.
  for (int k = 0; k < 2; k++) {
    float ph = fract(uTime / 24. + float(k) * .5);
    float a = -ph * 24. * 1.6 / (r * sqrt(r));
    vec3 w = e * cos(a) + cross(uDiscN, e) * sin(a) ;
    n += (1. - abs(ph * 2. - 1.)) * fbm(w * 2.4 + vec3(0., r * 3.4, float(k) * 9.));
  }
  float heat = smoothstep(6.5, 2.4, r);
  float density = smoothstep(2.3, 2.9, r) * smoothstep(6.5, 3.6, r) * smoothstep(.22, .75, n);
  vec3 c = mix(vec3(1., .16, .03), vec3(1., .5, .16), smoothstep(0., .55, heat));
  c = mix(c, vec3(1., .9, .74), smoothstep(.55, 1., heat));
  // The side that turns toward you is brighter.
  float beam = pow(1. + .5 * dot(cross(uDiscN, e), -d), 3.);
  return vec4(c * (.35 + 2.4 * heat * heat) * beam, 1.) * density;
}

void main() {
  vec3 d = normalize(uFwd * uFoc + uRight * (vNdc.x - uShift.x) * uAspect + uUp * (vNdc.y - uShift.y));
  vec3 p = uCam;
  float t = -dot(p, d);
  float b2 = dot(p, p) - t * t;
  bool inside = dot(p, p) < REACH * REACH;
  vec3 col = vec3(0.);
  float clear = 1.;
  bool eaten = false;
  vec3 straight = d;
  if (b2 < REACH * REACH && (t > 0. || inside)) {
    if (!inside) p += d * (t - sqrt(REACH * REACH - b2));
    vec3 hv = cross(p, d);
    float h2 = dot(hv, hv);
    for (int i = 0; i < 120; i++) {
      float r2 = dot(p, p);
      // Light that comes inside 1.5 radii never leaves.
      if (r2 < 2.2) { eaten = true; break; }
      if (r2 > REACH * REACH + 1. && dot(p, d) > 0.) break;
      float r = sqrt(r2);
      float dt = .08 * r;
      d -= 1.5 * h2 * p / (r2 * r2 * r) * dt;
      vec3 np = p + d * dt;
      float s0 = dot(p, uDiscN), s1 = dot(np, uDiscN);
      if (s0 * s1 < 0.) {
        vec4 c = disc(mix(p, np, s0 / (s0 - s1)), normalize(d));
        col += clear * c.rgb * uDiscLight;
        clear *= 1. - min(c.a, 1.) * .85;
      }
      p = np;
    }
    // Ease back to straight light at the edge of the traced region, so it has no seam.
    d = mix(straight, normalize(d), smoothstep(REACH, REACH * .5, sqrt(b2)));
  }
  if (!eaten) col += clear * sky(normalize(d));
  o = vec4(col, 1.);
}`;

/** One glowing cloud for each group. */
export const CLOUD_VS = `${HEAD}${CAMERA}
layout(location=0) in vec4 aSphere;
layout(location=1) in vec4 aColor; // rgb, seed
layout(location=2) in float aLight;
out vec2 vUv;
out vec4 vColor;
void main() {
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  vUv = q;
  float near = smoothstep(aSphere.w * .4, aSphere.w * 1.6, dot(aSphere.xyz - uCam, uFwd));
  vColor = vec4(aColor.rgb * aLight * near * unhidden(aSphere.xyz), aColor.a);
  gl_Position = project(aSphere.xyz + (uRight * q.x + uUp * q.y) * aSphere.w * 1.9);
}`;
export const CLOUD_FS = `${HEAD}${NOISE}
in vec2 vUv;
in vec4 vColor;
uniform float uTime;
out vec4 o;
void main() {
  float r = length(vUv);
  if (r > 1.) discard;
  vec3 p = vec3(vUv * 1.7, vColor.a * 17. + uTime * .02);
  float w = fbm(p + 4.);
  float n = fbm(p * 1.5 + w * 1.8);
  float shape = smoothstep(1., .1, r + (w - .45) * .9);
  float fil = pow(1. - abs(n * 2. - 1.), 5.);
  o = vec4(vColor.rgb * shape * (n * n * .42 + fil * .13) * (1. - r), 0.);
}`;

/** Links: ribbons along a curve, with pulses that travel from one note to the other. */
export const LINK_SEGMENTS = 20;
export const LINK_VS = `${HEAD}${CAMERA}
layout(location=0) in vec3 aA;
layout(location=1) in vec3 aC;
layout(location=2) in vec3 aB;
layout(location=3) in vec3 aColA;
layout(location=4) in vec3 aColB;
layout(location=5) in vec2 aInfo; // seed, mention
layout(location=6) in float aLight;
uniform float uPx;
out vec3 vColor;
out vec4 vInfo; // along, across, seed, mention
out float vLen;
vec3 curve(float t) { return mix(mix(aA, aC, t), mix(aC, aB, t), t); }
void main() {
  float t = float(gl_VertexID >> 1) / ${LINK_SEGMENTS}.;
  float side = float(gl_VertexID & 1) * 2. - 1.;
  vec3 w = curve(t);
  vec4 p = project(w), q = project(curve(t + .02));
  vec2 dir = (q.xy / max(q.w, .05) - p.xy / max(p.w, .05)) * uRes;
  vec2 n = normalize(vec2(-dir.y, dir.x) + 1e-5);
  float px = uPx * (1.5 + 1.2 * aLight);
  p.xy += n * side * px * 2. / uRes * p.w;
  vColor = mix(aColA, aColB, t) * aLight * unhidden(w) * clamp(p.w * .4, 0., 1.);
  vInfo = vec4(t, side, aInfo);
  vLen = distance(aA, aB);
  gl_Position = p;
}`;
export const LINK_FS = `${HEAD}
in vec3 vColor;
in vec4 vInfo;
in float vLen;
uniform float uTime;
out vec4 o;
void main() {
  float edge = 1. - vInfo.y * vInfo.y;
  float dash = vInfo.w > .5 ? smoothstep(.4, .55, abs(fract(vInfo.x * vLen * 3.) * 2. - 1.)) : 1.;
  float ph = fract(vInfo.x - uTime * .9 / (vLen + 2.) + vInfo.z);
  float pulse = exp(-pow((ph - .5) * (vLen + 2.) * 2.2, 2.));
  o = vec4(vColor * edge * (dash * .42 + pulse * 1.9), 0.);
}`;

/** Notes: stars. Well-connected notes get lens spikes; the chosen note gets a turning ring. */
export const NOTE_VS = `${HEAD}${CAMERA}
layout(location=0) in vec3 aPos;
layout(location=1) in vec2 aState; // light, chosen
layout(location=2) in vec4 aColor; // rgb, size
layout(location=3) in vec2 aInfo; // seed, spikes
uniform float uPx;
out vec2 vUv;
out vec3 vColor;
out vec3 vInfo; // chosen, spikes, core radius
void main() {
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  vec4 p = project(aPos);
  float px = clamp(aColor.a * uFoc * uRes.y * .5 / max(p.w, .1), 2.2 * uPx, 15. * uPx);
  vUv = q * 6.;
  float breathe = .9 + .1 * sin(uTime * 1.3 + aInfo.x * 40.);
  vColor = aColor.rgb * aState.x * breathe * unhidden(aPos);
  vInfo = vec3(aState.y, aInfo.y, uTime);
  p.xy += q * px * 6. * 2. / uRes * p.w;
  gl_Position = p;
}`;
export const NOTE_FS = `${HEAD}
in vec2 vUv;
in vec3 vColor;
in vec3 vInfo;
out vec4 o;
void main() {
  float r = length(vUv);
  if (r > 6.) discard;
  float fade = smoothstep(6., 2., r);
  float core = smoothstep(1.1, .1, r);
  float glow = .5 / (1. + r * r * 1.6) * fade;
  vec2 a = abs(vUv);
  float spikes = (exp(-a.y * 7.) * exp(-a.x * .8) + exp(-a.x * 7.) * exp(-a.y * .8)) * vInfo.y * fade;
  vec3 c = vColor * (glow + spikes * .9) + mix(vColor, vec3(dot(vColor, vec3(.4))), .55) * core * core * 3.2;
  if (vInfo.x > .5) {
    float ang = atan(vUv.y, vUv.x) + vInfo.z * .5;
    float seg = smoothstep(.12, .2, abs(fract(ang / 6.2832 * 3.) - .5));
    c += (smoothstep(.16, .04, abs(r - 3.1)) * seg + smoothstep(.09, .02, abs(r - 3.8)) * .35) * vec3(1., .8, .62);
  }
  o = vec4(c, 0.);
}`;

export const BLUR_FS = `${HEAD}
in vec2 vNdc;
uniform sampler2D uTex;
uniform vec2 uStep;
uniform float uCut;
out vec4 o;
void main() {
  vec2 uv = vNdc * .5 + .5;
  vec3 s = vec3(0.);
  float w = 0.;
  for (int i = -5; i <= 5; i++) {
    float k = exp(-float(i * i) / 9.);
    s += max(texture(uTex, uv + uStep * float(i)).rgb - uCut, 0.) * k;
    w += k;
  }
  o = vec4(s / w, 1.);
}`;

export const FINISH_FS = `${HEAD}
in vec2 vNdc;
uniform sampler2D uTex, uBloom;
uniform float uTime;
out vec4 o;
void main() {
  vec2 uv = vNdc * .5 + .5;
  float r2 = dot(vNdc, vNdc);
  vec2 ca = vNdc * r2 * .0009;
  vec3 c = vec3(texture(uTex, uv + ca).r, texture(uTex, uv).g, texture(uTex, uv - ca).b);
  c += texture(uBloom, uv).rgb * 1.1;
  c = 1. - exp(-c * 1.25);
  c *= 1. - .22 * r2;
  float g = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 61., vec2(12.9898, 78.233))) * 43758.5453);
  o = vec4(c + (g - .5) * .018, 1.);
}`;
