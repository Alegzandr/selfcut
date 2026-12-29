/**
 * Shaders of the motion blur engine (see `motionBlur.ts` for how they chain).
 *
 * Every texture here keeps row 0 at the TOP of the picture, so a flow vector is
 * (right, down) in pixels of the flow texture. Only `RESOLVE_FRAG` flips, on its
 * way to the canvas.
 */

export const FULLSCREEN_VERT = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
out vec4 o;
`;

/** What two patches are compared on: detail, brightness, and colour. */
const MATCH = `
float mismatch(vec4 a, vec4 b) {
  vec4 e = abs(a - b);
  return e.x + 0.3 * e.y + 0.8 * (e.z + e.w);
}`;

/** The picture at flow resolution, perceptual: luma, then two colour differences. */
export const LUMA_FRAG = `${HEAD}
uniform sampler2D uTex;
void main() {
  vec3 c = pow(max(texture(uTex, uv).rgb, 0.0), vec3(1.0 / 2.2));   // from linear light
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  o = vec4(y, (c.b - y) * 0.54, (c.r - y) * 0.63, 1.0);
}`;

/** One pyramid step down: a 4x4 binomial in four bilinear fetches. */
export const DOWN_FRAG = `${HEAD}
uniform sampler2D uTex;
void main() {
  vec2 t = 0.75 / vec2(textureSize(uTex, 0));
  o = 0.25 * (texture(uTex, uv + vec2(-t.x, -t.y)) + texture(uTex, uv + vec2(t.x, -t.y))
            + texture(uTex, uv + vec2(-t.x,  t.y)) + texture(uTex, uv + vec2(t.x,  t.y)));
}`;

/**
 * Structure part of the luma: the picture minus most of its own local average.
 * Tracking that instead of the brightness is what keeps a flash, a passing
 * shadow or an exposure ramp from being read as movement. Luma and colour ride
 * along for the block comparisons.
 */
export const DETAIL_FRAG = `${HEAD}
uniform sampler2D uTex;
void main() {
  vec2 t = 1.0 / vec2(textureSize(uTex, 0));
  float sum = 0.0, w = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    float k = exp(-float(x * x + y * y) / 4.0);
    sum += k * texture(uTex, uv + vec2(x, y) * t * 1.5).r;
    w += k;
  }
  vec3 c = texture(uTex, uv).rgb;
  o = vec4(c.r - 0.75 * sum / w, c);
}`;

/** Carry a coarser level's flow up, rescaled to this level's pixels. */
export const UPSAMPLE_FRAG = `${HEAD}
uniform sampler2D uFlow;
uniform vec2 uRatio;
void main() { o = vec4(texture(uFlow, uv).xy * uRatio, 0.0, 1.0); }`;

/**
 * Exhaustive block search at one coarse level.
 *
 * A pyramid loses an object that is smaller than the distance it covers: by the
 * time its movement is a pixel long, the object itself has been averaged away.
 * So one level also looks at every displacement in a window, and takes it over
 * the pyramid's answer only where it explains the picture clearly better.
 */
export const SEARCH_FRAG = `${HEAD}${MATCH}
uniform sampler2D uA, uB, uFlow;
uniform int uRadius;
float cost(ivec2 p, vec2 d, ivec2 size) {
  vec2 inv = 1.0 / vec2(size);
  float s = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 q = clamp(p + ivec2(x, y), ivec2(0), size - 1);
    s += mismatch(texelFetch(uA, q, 0), texture(uB, (vec2(q) + 0.5 + d) * inv));
  }
  return s / 9.0;
}
void main() {
  ivec2 size = textureSize(uA, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 f = texelFetch(uFlow, p, 0).xy;
  float base = cost(p, f, size);
  if (base < 0.02) { o = vec4(f, 0.0, 1.0); return; }
  float best = 1e9;
  vec2 bestD = f;
  for (int y = -uRadius; y <= uRadius; y++) for (int x = -uRadius; x <= uRadius; x++) {
    vec2 d = vec2(x, y);
    vec2 q = vec2(p) + d;
    if (q.x < 0.0 || q.y < 0.0 || q.x >= float(size.x) || q.y >= float(size.y)) continue;
    float c = cost(p, d, size) + 0.0004 * length(d);
    if (c < best) { best = c; bestD = d; }
  }
  o = vec4(best < 0.5 * base ? bestD : f, 0.0, 1.0);
}`;

/**
 * Let each pixel take a neighbour's vector when it explains its surroundings
 * better. The smoothness term rounds a motion edge off; this puts it back on the
 * outline of the object, since the pixels either side of it prefer the vector of
 * their own side. It also spreads what the search found on a few pixels.
 */
export const PROPAGATE_FRAG = `${HEAD}${MATCH}
uniform sampler2D uA, uB, uFlow;
uniform int uStep;
float cost(ivec2 p, vec2 d, ivec2 size) {
  vec2 inv = 1.0 / vec2(size);
  vec4 c = texelFetch(uA, p, 0);
  float s = 0.0, w = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    if (((x + y) & 1) != 0) continue;
    ivec2 q = clamp(p + ivec2(x, y), ivec2(0), size - 1);
    vec4 a = texelFetch(uA, q, 0);
    // Neighbours of another colour are likely another object: they count less.
    float k = exp(-8.0 * (abs(a.y - c.y) + 2.0 * (abs(a.z - c.z) + abs(a.w - c.w))));
    s += k * min(mismatch(a, texture(uB, (vec2(q) + 0.5 + d) * inv)), 0.35);
    w += k;
  }
  vec2 to = (vec2(p) + 0.5 + d) * inv;
  bool outside = to.x < 0.0 || to.y < 0.0 || to.x > 1.0 || to.y > 1.0;
  return s / w + (outside ? 0.03 : 0.0);
}
void main() {
  ivec2 size = textureSize(uA, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 f = texelFetch(uFlow, p, 0).xy;
  float best = cost(p, f, size) - 0.004;
  vec2 bestF = f;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.7853982;
    ivec2 q = clamp(p + ivec2(round(vec2(cos(a), sin(a)) * float(uStep))), ivec2(0), size - 1);
    vec2 g = texelFetch(uFlow, q, 0).xy;
    if (dot(g - f, g - f) < 0.06) continue;
    float c = cost(p, g, size);
    if (c < best) { best = c; bestF = g; }
  }
  // Standing still is always worth asking about: a caption, a logo or a game's
  // interface is thin, and the moving picture behind it outvotes it otherwise.
  if (dot(bestF, bestF) > 0.06) {
    float c = cost(p, vec2(0.0), size);
    if (c < best) bestF = vec2(0.0);
  }
  o = vec4(bestF, 0.0, 1.0);
}`;

/** Linearize the match around the current flow: residual, gradient, edge weight. */
export const WARP_FRAG = `${HEAD}
uniform sampler2D uA, uB, uFlow;
void main() {
  vec2 inv = 1.0 / vec2(textureSize(uA, 0));
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 f = texelFetch(uFlow, p, 0).xy;
  vec2 q = uv + f * inv;
  float a = texelFetch(uA, p, 0).r;
  float b = texture(uB, q).r;
  vec2 gb = 0.5 * vec2(texture(uB, q + vec2(inv.x, 0.0)).r - texture(uB, q - vec2(inv.x, 0.0)).r,
                       texture(uB, q + vec2(0.0, inv.y)).r - texture(uB, q - vec2(0.0, inv.y)).r);
  vec2 ga = 0.5 * vec2(texture(uA, uv + vec2(inv.x, 0.0)).g - texture(uA, uv - vec2(inv.x, 0.0)).g,
                       texture(uA, uv + vec2(0.0, inv.y)).g - texture(uA, uv - vec2(0.0, inv.y)).g);
  // A pixel whose match falls outside the picture has no evidence at all: its
  // gradient is dropped, so the smoothness term alone fills it in.
  float inside = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  o = vec4(b - a - dot(gb, f), gb, max(0.08, exp(-9.0 * pow(length(ga), 0.8))));
  o.xyz *= inside;
}`;

/** TV-L1, primal step: pointwise threshold on the data term, plus div(p). */
export const PRIMAL_FRAG = `${HEAD}
uniform sampler2D uFlow, uDual, uWarp;
uniform float uLambdaTheta, uTheta;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 last = textureSize(uFlow, 0) - 1;
  vec2 u = texelFetch(uFlow, p, 0).xy;
  vec4 w = texelFetch(uWarp, p, 0);
  float g2 = dot(w.yz, w.yz);
  float rho = w.x + dot(w.yz, u);
  vec2 v = u;
  if (g2 > 1e-9) {
    float l = uLambdaTheta * g2;
    if (rho < -l) v += uLambdaTheta * w.yz;
    else if (rho > l) v -= uLambdaTheta * w.yz;
    else v -= rho * w.yz / g2;
  }
  vec4 d = texelFetch(uDual, p, 0);
  vec4 dl = p.x > 0 ? texelFetch(uDual, p - ivec2(1, 0), 0) : vec4(0.0);
  vec4 du = p.y > 0 ? texelFetch(uDual, p - ivec2(0, 1), 0) : vec4(0.0);
  if (p.x == last.x) d.xz = vec2(0.0);
  if (p.y == last.y) d.yw = vec2(0.0);
  vec2 div = vec2(d.x - dl.x + d.y - du.y, d.z - dl.z + d.w - du.w);
  o = vec4(v + uTheta * div, 0.0, 1.0);
}`;

/** TV-L1, dual step, weighted so motion is allowed to break where the picture does. */
export const DUAL_FRAG = `${HEAD}
uniform sampler2D uFlow, uDual, uWarp;
uniform float uTauTheta;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 last = textureSize(uFlow, 0) - 1;
  vec2 u = texelFetch(uFlow, p, 0).xy;
  vec2 ux = p.x < last.x ? texelFetch(uFlow, p + ivec2(1, 0), 0).xy - u : vec2(0.0);
  vec2 uy = p.y < last.y ? texelFetch(uFlow, p + ivec2(0, 1), 0).xy - u : vec2(0.0);
  float g = texelFetch(uWarp, p, 0).w;
  if (g <= 0.0) g = 1.0;
  vec4 d = texelFetch(uDual, p, 0);
  vec2 n = vec2(length(vec2(ux.x, uy.x)), length(vec2(ux.y, uy.y)));
  vec2 k = 1.0 + uTauTheta * n / g;
  o = vec4((d.xy + uTauTheta * vec2(ux.x, uy.x)) / k.x, (d.zw + uTauTheta * vec2(ux.y, uy.y)) / k.y);
}`;

/** 3x3 median per component: removes a lone wrong vector, keeps a motion edge. */
export const MEDIAN_FRAG = `${HEAD}
uniform sampler2D uFlow;
#define S(a, b) t = a; a = min(a, b); b = max(t, b);
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 last = textureSize(uFlow, 0) - 1;
  vec2 v[9];
  int n = 0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
    v[n++] = texelFetch(uFlow, clamp(p + ivec2(x, y), ivec2(0), last), 0).xy;
  vec2 t;
  S(v[1], v[2]) S(v[4], v[5]) S(v[7], v[8]) S(v[0], v[1]) S(v[3], v[4]) S(v[6], v[7])
  S(v[1], v[2]) S(v[4], v[5]) S(v[7], v[8]) S(v[0], v[3]) S(v[5], v[8]) S(v[4], v[7])
  S(v[3], v[6]) S(v[1], v[4]) S(v[2], v[5]) S(v[4], v[7]) S(v[4], v[2]) S(v[6], v[4])
  S(v[4], v[2])
  o = vec4(v[4], 0.0, 1.0);
}`;

/** Hand a vector its neighbourhood does not share to the nearest one it does. */
export const SPECKLE_FRAG = `${HEAD}${MATCH}
uniform sampler2D uFlow, uA;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 last = textureSize(uFlow, 0) - 1;
  vec2 f = texelFetch(uFlow, p, 0).xy;
  vec4 c = texelFetch(uA, p, 0);
  int kin = 0;
  float best = 1e9;
  vec2 other = f;
  float reach = 1.0 + 0.05 * length(f);
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    if (x == 0 && y == 0) continue;
    ivec2 q = clamp(p + ivec2(x, y), ivec2(0), last);
    vec2 g = texelFetch(uFlow, q, 0).xy;
    if (length(g - f) < reach) { kin++; continue; }
    float e = mismatch(c, texelFetch(uA, q, 0)) + 0.03 * length(vec2(x, y));
    if (e < best) { best = e; other = g; }
  }
  o = vec4(kin < 6 ? other : f, 0.0, 1.0);
}`;

/**
 * Confidence of each vector, from its round trip.
 *
 * Following a pixel to the other frame and back has to land where it started.
 * It does not for a pixel the other frame does not show - hidden by something
 * passing in front - and that is exactly what tells the background from the
 * object in front of it further down, with no matte to draw.
 *
 * z: confidence. w: share of the frame that matched, read from the last mip to
 * recognise a cut.
 */
export const CONFIDENCE_FRAG = `${HEAD}${MATCH}
uniform sampler2D uFlow, uBack, uA, uB;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 inv = 1.0 / vec2(textureSize(uFlow, 0));
  vec2 f = texelFetch(uFlow, p, 0).xy;
  vec2 q = uv + f * inv;
  float inside = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  vec2 b = texture(uBack, q).xy;
  float err = length(f + b) / (0.6 + 0.08 * length(f));
  float photo = mismatch(texelFetch(uA, p, 0), texture(uB, q));
  float trip = 1.0 - smoothstep(0.7, 1.6, err);
  o = vec4(f, inside * trip * (1.0 - smoothstep(0.15, 0.4, photo)),
           inside * trip * (1.0 - smoothstep(0.08, 0.2, photo)));
}`;

/** Confident vectors, weighted towards the movement of the frame as a whole. */
export const EVIDENCE_FRAG = `${HEAD}
uniform sampler2D uFlow;
void main() {
  vec4 f = texelFetch(uFlow, ivec2(gl_FragCoord.xy), 0);
  vec2 mean = textureLod(uFlow, vec2(0.5), 20.0).xy;
  float w = f.z * f.z / (1.0 + dot(f.xy - mean, f.xy - mean) * 0.05);
  o = vec4(f.xy * w, w, 1.0);
}`;

/**
 * Give a vector to the pixels the other frame hides.
 *
 * What an object is about to cover has no match ahead, but it was in plain sight
 * the frame before: its movement there is carried on. Failing that, it takes the
 * movement of the background around it. Either way it is marked as lying behind,
 * so that whatever covers it wins.
 */
export const COMPLETE_FRAG = `${HEAD}
uniform sampler2D uFlow, uOther, uEvidence;
const int OUTLINE = 2;
const float SURE = 0.6;
uniform float uCarry;            // -(interval ahead / interval behind), 0 = no such frame
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 f = texelFetch(uFlow, p, 0);
  vec4 behind = texelFetch(uOther, p, 0);
  float known = smoothstep(0.1, 0.5, f.z);
  vec2 fill = vec2(0.0);
  float got = 0.0;
  if (uCarry != 0.0 && behind.z > 0.3) {
    fill = behind.xy * uCarry;
    got = 0.3;
  } else {
    for (int l = 2; l < 9; l++) {
      vec4 e = textureLod(uEvidence, uv, float(l));
      if (e.z > 0.03) { fill = e.xy / e.z; got = 0.1; break; }
    }
  }
  vec4 own = got > 0.0 && known <= 0.5 ? vec4(fill, got, f.w) : f;
  // The outline of an object is a mix of it and what is behind. Left with the
  // background's vector it would stay put as a thin ghost of the object, so the
  // object takes a little more: background carried along is lost in the trail.
  vec2 mean = textureLod(uFlow, vec2(0.5), 20.0).xy;
  float apart = length(own.xy - mean) + 1.0;
  ivec2 last = textureSize(uFlow, 0) - 1;
  for (int y = -OUTLINE; y <= OUTLINE; y++) for (int x = -OUTLINE; x <= OUTLINE; x++) {
    vec4 g = texelFetch(uFlow, clamp(p + ivec2(x, y), ivec2(0), last), 0);
    float d = length(g.xy - mean);
    // Past the first ring, only pixels unsure of their own movement.
    if (max(abs(x), abs(y)) > 1 && f.z > SURE) continue;
    if (g.z > 0.6 && d > apart) { apart = d; own.xyz = g.xyz; }
  }
  o = own;
}`;

/** Longest confident vector of each cell, for the CPU to size the sampling. */
export const EXTENT_FRAG = `${HEAD}
uniform sampler2D uFlow;
void main() {
  vec2 cell = vec2(textureSize(uFlow, 0)) / vec2(32.0, 18.0);
  vec2 from = floor(gl_FragCoord.xy) * cell;
  float m = 0.0;
  for (int y = 0; y < 12; y++) for (int x = 0; x < 12; x++) {
    vec4 f = texelFetch(uFlow, ivec2(from + (vec2(x, y) + 0.5) / 12.0 * cell), 0);
    if (f.z > 0.5) m = max(m, length(f.xy));
  }
  o = vec4(m, 0.0, 0.0, 1.0);
}`;

/**
 * Throw every flow pixel forward to the instant `uT`, one vector per landing
 * spot.
 *
 * Where several land together the one in front must win, whole: averaging two
 * vectors points at neither place, and shows as specks along every outline. So
 * the depth test decides. Confident pixels go before the ones about to be
 * hidden; at equal confidence, the one that moves differently from the frame as
 * a whole does (a thin object crossing a background both frames show).
 */
export const SPLAT_VERT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uFlow;
uniform float uT;
flat out vec2 vFlow;
flat out vec2 vAt;
flat out float vDepth;
void main() {
  ivec2 size = textureSize(uFlow, 0);
  ivec2 p = ivec2(gl_VertexID % size.x, gl_VertexID / size.x);
  vec4 f = texelFetch(uFlow, p, 0);
  vec4 mean = textureLod(uFlow, vec2(0.5), 20.0);
  float apart = clamp(length(f.xy - mean.xy) / (2.0 + 0.5 * length(mean.xy)), 0.0, 1.0);
  vFlow = f.xy;
  vDepth = 0.9 - 0.4 * smoothstep(0.1, 0.7, f.z) - 0.3 * apart;
  vAt = vec2(p) + 0.5 + uT * f.xy;
  gl_Position = vec4(vAt / vec2(size) * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 3.0;
}`;

export const SPLAT_FRAG = `#version 300 es
precision highp float;
flat in vec2 vFlow;
flat in vec2 vAt;
flat in float vDepth;
out vec4 o;
void main() {
  vec2 d = gl_FragCoord.xy - vAt;
  float r = dot(d, d);
  if (r > 1.1) discard;
  // Between equals, the nearest: that is what keeps a smooth field smooth.
  gl_FragDepth = vDepth + 0.05 * r;
  o = vec4(vFlow, 0.0, 1.0);
}`;

/**
 * The scene as it stood during one slice of the exposure, added to the total.
 *
 * Each output pixel finds which source pixel had moved there, reads it from the
 * frame nearest the middle of the exposure, and falls back on the other frame
 * only for what that one does not show - the background an object uncovers. The
 * slice itself is averaged along the vector, so the trail is continuous however
 * few slices there are.
 */
export const GATHER_FRAG = `${HEAD}
uniform sampler2D uA, uB, uSplatA, uSplatB, uFlowA;
uniform vec2 uFlowSize;
uniform vec2 uOutSize;
uniform float uT, uSlice, uWeight, uAnchorB, uUseA, uUseB;

vec4 fetchPm(sampler2D s, vec2 p) {
  vec4 c = textureLod(s, p, 0.0);
  return vec4(c.rgb * c.a, c.a);
}
// Average along the vector over the slice; .w of \`seen\` is the share inside.
vec4 along(sampler2D s, vec2 at, vec2 flowUv, float t, out float seen) {
  float px = length(flowUv * uOutSize) * uSlice;
  int n = clamp(int(ceil(px / 1.5)), 1, 24);
  vec4 sum = vec4(0.0);
  seen = 0.0;
  for (int i = 0; i < n; i++) {
    float d = ((float(i) + 0.5) / float(n) - 0.5) * uSlice;
    vec2 q = at - (t + d) * flowUv;
    seen += step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
    sum += fetchPm(s, q);
  }
  seen /= float(n);
  return sum / float(n);
}
// The frame's picture at this instant, and in .a of the pair how much of the
// spot it covers. Vectors are only interpolated where they agree; across the
// outline of an object it is the COLOURS either side that are mixed.
vec4 moved(sampler2D s, sampler2D splat, float t, out float cover) {
  vec2 at = uv * uFlowSize - 0.5;
  ivec2 base = ivec2(floor(at));
  vec2 k = at - vec2(base);
  ivec2 last = ivec2(uFlowSize) - 1;
  vec4 v[4];
  float w[4];
  vec2 sum = vec2(0.0), lo = vec2(1e9), hi = vec2(-1e9);
  cover = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec2 c = ivec2(i & 1, i >> 1);
    v[i] = texelFetch(splat, clamp(base + c, ivec2(0), last), 0);
    w[i] = (c.x == 1 ? k.x : 1.0 - k.x) * (c.y == 1 ? k.y : 1.0 - k.y) * v[i].a;
    if (v[i].a > 0.0) { lo = min(lo, v[i].xy); hi = max(hi, v[i].xy); }
    sum += v[i].xy * w[i];
    cover += w[i];
  }
  if (cover < 1e-4) { cover = 0.0; return vec4(0.0); }
  float seen;
  vec4 c;
  if (length(hi - lo) < 0.75 + 0.04 * length(hi)) {
    c = along(s, uv, sum / cover / uFlowSize, t, seen);
    cover *= seen;
    return c;
  }
  vec4 mixed = vec4(0.0);
  float got = 0.0;
  for (int i = 0; i < 4; i++) {
    if (w[i] <= 0.0) continue;
    c = along(s, uv, v[i].xy / uFlowSize, t, seen);
    mixed += c * w[i] * seen;
    got += w[i] * seen;
  }
  cover = got;
  return mixed / max(got, 1e-5);
}
void main() {
  // A cut between the two frames: nothing to track, show the anchor as it is.
  float cut = 1.0 - smoothstep(0.12, 0.25, textureLod(uFlowA, vec2(0.5), 20.0).w);
  vec4 still = uAnchorB > 0.5 ? fetchPm(uB, uv) : fetchPm(uA, uv);
  if (cut >= 1.0) { o = still * uWeight; return; }

  float ta = 0.0, tb = 0.0;
  vec4 ca = vec4(0.0), cb = vec4(0.0);
  bool first = uAnchorB < 0.5;
  if (first || uUseA > 0.5) ca = moved(uA, uSplatA, uT, ta);
  if (!first || uUseB > 0.5) cb = moved(uB, uSplatB, 1.0 - uT, tb);
  // The anchor answers for all it covers, the other frame for the rest.
  float wa = first ? ta : (1.0 - tb) * ta;
  float wb = first ? (1.0 - ta) * tb : tb;
  vec4 c = (ca * wa + cb * wb + still * 1e-4) / (wa + wb + 1e-4);
  o = mix(c, still, cut) * uWeight;
}`;

/** Back from accumulated light to an 8-bit picture. */
export const RESOLVE_FRAG = `${HEAD}
uniform sampler2D uTex;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec4 c = texture(uTex, vec2(uv.x, 1.0 - uv.y));
  vec3 l = clamp(c.rgb / max(c.a, 1e-5), 0.0, 1.0);
  vec3 s = mix(l * 12.92, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), l));
  // Under half a code value: a still area rounds back to exactly its source.
  s += (ign(gl_FragCoord.xy) - 0.5) * 0.8 / 255.0;
  o = vec4(s, c.a);
}`;
