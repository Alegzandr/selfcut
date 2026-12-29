/**
 * Motion blur computed from the footage itself.
 *
 * What a camera with a slower shutter would have recorded: the average, in
 * light, of everything the scene did while the shutter was open. The frames only
 * hold a few instants of it, so the movement between them is measured (dense
 * optical flow, both ways) and the instants in between are rebuilt from it, then
 * averaged. An object in front smears over the background, and the background it
 * uncovers comes from the neighbouring frame that shows it.
 *
 * One pair of consecutive frames is analysed once and cached, so a sequential
 * walk (playback, export) costs one analysis per source frame. Nothing carries
 * over from one output frame to the next: the picture depends on the frames of
 * its own exposure and on nothing else, which is what lets the workers of a
 * parallel export each render their slice and agree.
 *
 * Like the colour pass, one engine is memoized per thread, its canvas is reused
 * across calls, and without WebGL2 it answers null and the frame draws as shot.
 */
import type { DrawableFrame } from '../media/stillImage';
import { frameColorSpace, frameTexSource } from '../media/frameSource';
import { planExposure } from '../media/exposure';
import {
  COMPLETE_FRAG,
  CONFIDENCE_FRAG,
  DETAIL_FRAG,
  DOWN_FRAG,
  DUAL_FRAG,
  EVIDENCE_FRAG,
  EXTENT_FRAG,
  FULLSCREEN_VERT,
  GATHER_FRAG,
  LUMA_FRAG,
  MEDIAN_FRAG,
  PRIMAL_FRAG,
  PROPAGATE_FRAG,
  RESOLVE_FRAG,
  SEARCH_FRAG,
  SPECKLE_FRAG,
  SPLAT_FRAG,
  SPLAT_VERT,
  UPSAMPLE_FRAG,
  WARP_FRAG,
} from './motionBlurShaders';

export interface MotionFrame {
  /** Names this decoded picture for the caches; unique per source and instant. */
  key: string;
  timestamp: number;
  frame: DrawableFrame;
}

/** `draft` keeps up with playback; `final` is the paused picture and the export. */
export type MotionQuality = 'draft' | 'final';

export interface MotionBlurRequest {
  /** Consecutive frames in time order, spanning the exposure where the source does. */
  frames: MotionFrame[];
  /** Middle of the exposure, source seconds. */
  centerSec: number;
  /** Half its length, source seconds. */
  halfSec: number;
  quality: MotionQuality;
}

interface Profile {
  /** Long side of the flow field. */
  flowSize: number;
  /** Long side the picture is rendered at. */
  maxOutput: number;
  warps: number;
  iterations: number;
  searchRadius: number;
  /** Fixed slice count, or null to size it on the measured movement. */
  slices: number | null;
}

const PROFILES: Record<MotionQuality, Profile> = {
  draft: { flowSize: 448, maxOutput: 1280, warps: 2, iterations: 8, searchRadius: 11, slices: 8 },
  final: { flowSize: 960, maxOutput: 8192, warps: 5, iterations: 14, searchRadius: 14, slices: null },
};

/** TV-L1 weights for a luma in 0..1; the usual values, tuned for 0..255, rescaled. */
const LAMBDA = 45;
const THETA = 0.3;
const TAU = 0.25;

/** Long side of the finer of the two levels the exhaustive search runs at. */
const SEARCH_LEVEL = 128;
/** Smallest side worth a pyramid level. */
const MIN_LEVEL_SIDE = 10;

/** Distances a vector may travel to a neighbour at each level, in order. */
const PROPAGATE_STEPS = [8, 4, 2, 1];

/** Output pixels between two slices, and the bounds on how many there are. */
const SLICE_STEP_PX = 3;
const MIN_SLICES = 4;
const MAX_SLICES = 64;
/** Movement over the whole exposure below which there is nothing to blur. */
const STILL_PX = 0.15;

/** Texture bytes the caches may keep beyond what the current frame needs. */
const CACHE_BYTES = 160 * 1024 * 1024;

/**
 * `final` on a machine without a GPU, where the full analysis takes seconds per
 * frame: the draft's analysis, still at the full size of the picture.
 */
const SOFTWARE_FINAL: Profile = { ...PROFILES.draft, maxOutput: PROFILES.final.maxOutput, slices: null };

interface Tex {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer | null;
  depth?: WebGLRenderbuffer;
  w: number;
  h: number;
}

interface Level {
  w: number;
  h: number;
}

/** One uploaded picture and its pyramid (detail, luma, colour), per flow size. */
interface Picture {
  color: Tex;
  pyramid: Tex[];
  bytes: number;
  usedAt: number;
}

/** The movement between two pictures, each way, with its confidence. */
interface Pair {
  forward: Tex;
  backward: Tex;
  /** Longest confident movement in flow pixels, or null when it was not measured. */
  extent: number | null;
  bytes: number;
  usedAt: number;
}

type Uniform = number | [number, number] | Tex;

class Program {
  private readonly locations = new Map<string, WebGLUniformLocation | null>();
  private readonly integers = new Set<string>();
  readonly program: WebGLProgram;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    vert: string,
    frag: string,
  ) {
    const compile = (type: number, src: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader) ?? 'shader compile failed');
      }
      gl.attachShader(this.program, shader);
      gl.deleteShader(shader);
    };
    this.program = gl.createProgram()!;
    compile(gl.VERTEX_SHADER, vert);
    compile(gl.FRAGMENT_SHADER, frag);
    gl.linkProgram(this.program);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(this.program) ?? 'program link failed');
    }
    const count = gl.getProgramParameter(this.program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(this.program, i)!;
      this.locations.set(info.name, gl.getUniformLocation(this.program, info.name));
      if (info.type === gl.INT) this.integers.add(info.name);
    }
  }

  use(uniforms: Record<string, Uniform>): void {
    const { gl } = this;
    gl.useProgram(this.program);
    let unit = 0;
    for (const [name, value] of Object.entries(uniforms)) {
      const at = this.locations.get(name);
      if (!at) continue;
      if (typeof value === 'number') {
        if (this.integers.has(name)) gl.uniform1i(at, value);
        else gl.uniform1f(at, value);
      } else if (Array.isArray(value)) {
        gl.uniform2f(at, value[0], value[1]);
      } else {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, value.tex);
        gl.uniform1i(at, unit++);
      }
    }
  }
}

class MotionBlurEngine {
  private readonly pictures = new Map<string, Picture>();
  private readonly pairs = new Map<string, Pair>();
  /** Working textures by role and size, reused from frame to frame. */
  private readonly work = new Map<string, Tex>();
  private clock = 0;
  /** What the canvas currently shows, so repainting a paused frame costs nothing. */
  private shown = '';
  private scratch: OffscreenCanvasRenderingContext2D | null = null;
  /** Whether WebGL is emulated on the CPU. */
  private readonly software: boolean;
  /** False once the driver has refused a decoded frame in an sRGB texture directly. */
  private directUpload = true;

  private readonly luma: Program;
  private readonly down: Program;
  private readonly detail: Program;
  private readonly upsample: Program;
  private readonly search: Program;
  private readonly warp: Program;
  private readonly propagate: Program;
  private readonly evidence: Program;
  private readonly speckle: Program;
  private readonly complete: Program;
  private readonly primal: Program;
  private readonly dual: Program;
  private readonly median: Program;
  private readonly confidence: Program;
  private readonly extent: Program;
  private readonly splat: Program;
  private readonly gather: Program;
  private readonly resolve: Program;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly canvas: OffscreenCanvas,
  ) {
    const full = (frag: string) => new Program(gl, FULLSCREEN_VERT, frag);
    this.luma = full(LUMA_FRAG);
    this.down = full(DOWN_FRAG);
    this.detail = full(DETAIL_FRAG);
    this.upsample = full(UPSAMPLE_FRAG);
    this.search = full(SEARCH_FRAG);
    this.warp = full(WARP_FRAG);
    this.propagate = full(PROPAGATE_FRAG);
    this.evidence = full(EVIDENCE_FRAG);
    this.speckle = full(SPECKLE_FRAG);
    this.complete = full(COMPLETE_FRAG);
    this.primal = full(PRIMAL_FRAG);
    this.dual = full(DUAL_FRAG);
    this.median = full(MEDIAN_FRAG);
    this.confidence = full(CONFIDENCE_FRAG);
    this.extent = full(EXTENT_FRAG);
    this.splat = new Program(gl, SPLAT_VERT, SPLAT_FRAG);
    this.gather = full(GATHER_FRAG);
    this.resolve = full(RESOLVE_FRAG);
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    this.software = /swiftshader|llvmpipe|softpipe|basic render/i.test(renderer);
    gl.bindVertexArray(gl.createVertexArray());
    gl.disable(gl.DITHER);
  }

  render(req: MotionBlurRequest): OffscreenCanvas | null {
    const { frames, quality } = req;
    if (frames.length < 2 || !(req.halfSec > 0)) return null;
    // Emulated on the CPU, even a draft would freeze playback for seconds.
    if (quality === 'draft' && this.software) return null;
    const profile = quality === 'final' && this.software ? SOFTWARE_FINAL : PROFILES[quality];
    const first = frames[0]!.frame;
    const { displayWidth: srcW, displayHeight: srcH } = first;
    if (srcW < 2 || srcH < 2) return null;

    const id = `${quality}|${req.centerSec}|${req.halfSec}|${frames.map((f) => f.key).join('|')}`;
    if (this.shown === id) return this.canvas;
    this.shown = '';
    this.clock++;

    const [w, h] = fitWithin(srcW, srcH, profile.maxOutput);
    const [fw, fh] = fitWithin(srcW, srcH, profile.flowSize);
    const { gl } = this;
    gl.disable(gl.BLEND);

    // Only the pairs the exposure touches are analysed: with a short shutter on
    // a frame's own instant that is its two neighbours, whatever else was held.
    const stamps = frames.map((f) => f.timestamp);
    const probe = planExposure(stamps, req.centerSec, req.halfSec, 16);
    const pairs = new Map<number, Pair>();
    for (const slice of probe) {
      if (pairs.has(slice.pair)) continue;
      pairs.set(slice.pair, this.pair(frames[slice.pair]!, frames[slice.pair + 1]!, fw, fh, profile, quality));
    }

    let slices = profile.slices;
    if (slices === null) {
      // Longest path any pixel travels during the exposure, in output pixels.
      let longest = 0;
      for (const [index, pair] of pairs) {
        const share = probe.filter((s) => s.pair === index).reduce((sum, s) => sum + s.length, 0);
        longest += ((pair.extent ?? 0) * share * w) / fw;
      }
      if (longest < STILL_PX) {
        this.trim();
        return null;
      }
      slices = Math.min(MAX_SLICES, Math.max(MIN_SLICES, Math.ceil(longest / SLICE_STEP_PX)));
    }

    const accum = this.target('accum', w, h, gl.RGBA16F);
    gl.bindFramebuffer(gl.FRAMEBUFFER, accum.fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // Every pair's vectors, with the hidden pixels filled in from the pair before
    // or after it.
    const flows = new Map<number, [Tex, Tex]>();
    for (const [index, pair] of pairs) {
      const span = stamps[index + 1]! - stamps[index]!;
      const before = pairs.get(index - 1);
      const after = pairs.get(index + 1);
      flows.set(index, [
        this.completed(`${index}a`, pair.forward, before?.backward, before && -span / (stamps[index]! - stamps[index - 1]!)),
        this.completed(`${index}b`, pair.backward, after?.forward, after && -span / (stamps[index + 2]! - stamps[index + 1]!)),
      ]);
    }
    const splatA = this.splatTarget('splatA', fw, fh);
    const splatB = this.splatTarget('splatB', fw, fh);
    for (const slice of planExposure(stamps, req.centerSec, req.halfSec, slices)) {
      const flow = flows.get(slice.pair);
      if (!flow) continue;
      const a = this.picture(frames[slice.pair]!, fw, fh, quality);
      const b = this.picture(frames[slice.pair + 1]!, fw, fh, quality);
      this.throwFlow(flow[0], splatA, slice.t);
      this.throwFlow(flow[1], splatB, 1 - slice.t);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.draw(this.gather, accum, {
        uA: a.color,
        uB: b.color,
        uSplatA: splatA,
        uSplatB: splatB,
        uFlowA: flow[0],
        uFlowSize: [fw, fh],
        uOutSize: [w, h],
        uT: slice.t,
        uSlice: slice.length,
        uWeight: 1 / slices,
        uAnchorB: slice.anchor === 1 ? 1 : 0,
        // Past the first or last frame the movement is carried on from the one
        // frame there is; the far one has nothing to say about it.
        uUseA: slice.t <= 1 ? 1 : 0,
        uUseB: slice.t >= 0 ? 1 : 0,
      });
      gl.disable(gl.BLEND);
    }

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.draw(this.resolve, { fbo: null, w, h }, { uTex: accum });
    this.trim();
    if (gl.isContextLost()) return null;
    this.shown = id;
    return this.canvas;
  }

  // --- Textures ------------------------------------------------------------

  private texture(w: number, h: number, format: number, mips = false): Tex {
    const { gl } = this;
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const levels = mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w, h };
  }

  private free(t: Tex): void {
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fbo);
    if (t.depth) this.gl.deleteRenderbuffer(t.depth);
  }

  private target(role: string, w: number, h: number, format: number, mips = false): Tex {
    const existing = this.work.get(role);
    if (existing && existing.w === w && existing.h === h) return existing;
    if (existing) this.free(existing);
    const made = this.texture(w, h, format, mips);
    this.work.set(role, made);
    return made;
  }

  /** A target with a depth buffer: where vectors collide, one of them wins. */
  private splatTarget(role: string, w: number, h: number): Tex {
    const { gl } = this;
    const existing = this.work.get(role);
    const t = this.target(role, w, h, gl.RGBA16F);
    if (t === existing) return t;
    t.depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, t.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.depth);
    return t;
  }

  private draw(
    program: Program,
    to: Pick<Tex, 'fbo' | 'w' | 'h'>,
    uniforms: Record<string, Uniform>,
  ): void {
    const { gl } = this;
    program.use(uniforms);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, to.w, to.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Evict what the current frame did not use, oldest first, down to the budget. */
  private trim(): void {
    let total = 0;
    for (const p of this.pictures.values()) total += p.bytes;
    for (const p of this.pairs.values()) total += p.bytes;
    if (total <= CACHE_BYTES) return;
    const stale: { usedAt: number; bytes: number; drop: () => void }[] = [];
    for (const [key, p] of this.pictures) {
      stale.push({
        ...p,
        drop: () => {
          this.free(p.color);
          p.pyramid.forEach((t) => this.free(t));
          this.pictures.delete(key);
        },
      });
    }
    for (const [key, p] of this.pairs) {
      stale.push({
        ...p,
        drop: () => {
          this.free(p.forward);
          this.free(p.backward);
          this.pairs.delete(key);
        },
      });
    }
    stale.sort((a, b) => a.usedAt - b.usedAt);
    for (const entry of stale) {
      if (total <= CACHE_BYTES || entry.usedAt === this.clock) return;
      entry.drop();
      total -= entry.bytes;
    }
  }

  // --- Analysis ------------------------------------------------------------

  private picture(source: MotionFrame, fw: number, fh: number, quality: MotionQuality): Picture {
    const key = `${quality}:${source.key}`;
    const cached = this.pictures.get(key);
    if (cached) {
      cached.usedAt = this.clock;
      return cached;
    }
    const { gl } = this;
    const color = this.upload(source.frame);
    const pyramid: Tex[] = [];
    let bytes = color.w * color.h * 5.4;
    pyramidLevels(fw, fh).forEach(({ w, h }, i) => {
      const raw = this.target(`luma${i}`, w, h, gl.RGBA16F);
      if (i === 0) this.draw(this.luma, raw, { uTex: color });
      else this.draw(this.down, raw, { uTex: this.work.get(`luma${i - 1}`)! });
      const detail = this.texture(w, h, gl.RGBA16F);
      this.draw(this.detail, detail, { uTex: raw });
      pyramid.push(detail);
      bytes += w * h * 8;
    });
    const picture = { color, pyramid, bytes, usedAt: this.clock };
    this.pictures.set(key, picture);
    return picture;
  }

  /**
   * The frame as an sRGB texture, so every fetch comes back in linear light and
   * filtering averages light rather than code values.
   *
   * HDR and 10-bit frames go through a 2D canvas first: the result is an 8-bit
   * picture either way, and the canvas gives them the same conversion they get
   * when they are drawn without this effect.
   */
  private upload(frame: DrawableFrame): Tex {
    const { gl } = this;
    const { displayWidth: w, displayHeight: h } = frame;
    const t = this.texture(w, h, gl.SRGB8_ALPHA8, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const direct = this.directUpload && !frameColorSpace(frame).highBitDepth ? frameTexSource(frame) : null;
    let done = false;
    if (direct && sourceMatches(direct, w, h)) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, direct);
      done = gl.getError() === gl.NO_ERROR;
      if (!done && !gl.isContextLost()) this.directUpload = false;
    }
    if (!done) {
      this.scratch ??= new OffscreenCanvas(w, h).getContext('2d')!;
      const { canvas } = this.scratch;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      } else {
        this.scratch.clearRect(0, 0, w, h);
      }
      frame.draw(this.scratch, 0, 0, w, h, 0, 0, w, h);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    return t;
  }

  private pair(
    a: MotionFrame,
    b: MotionFrame,
    fw: number,
    fh: number,
    profile: Profile,
    quality: MotionQuality,
  ): Pair {
    const key = `${quality}:${a.key}>${b.key}`;
    const cached = this.pairs.get(key);
    if (cached) {
      cached.usedAt = this.clock;
      return cached;
    }
    const { gl } = this;
    const pa = this.picture(a, fw, fh, quality);
    const pb = this.picture(b, fw, fh, quality);
    const there = this.flow('there', pa.pyramid, pb.pyramid, profile);
    const back = this.flow('back', pb.pyramid, pa.pyramid, profile);
    const forward = this.texture(fw, fh, gl.RGBA16F, true);
    const backward = this.texture(fw, fh, gl.RGBA16F, true);
    this.draw(this.confidence, forward, { uFlow: there, uBack: back, uA: pa.pyramid[0]!, uB: pb.pyramid[0]! });
    this.draw(this.confidence, backward, { uFlow: back, uBack: there, uA: pb.pyramid[0]!, uB: pa.pyramid[0]! });
    this.mipmap(forward);
    this.mipmap(backward);
    const pair = {
      forward,
      backward,
      // Reading back waits for the GPU, which playback cannot afford.
      extent: profile.slices === null ? Math.max(this.measure(forward), this.measure(backward)) : null,
      bytes: fw * fh * 8 * 1.34 * 2,
      usedAt: this.clock,
    };
    this.pairs.set(key, pair);
    return pair;
  }

  private completed(name: string, flow: Tex, other?: Tex, carry = 0): Tex {
    const { gl } = this;
    const evidence = this.target('evidence', flow.w, flow.h, gl.RGBA16F, true);
    this.draw(this.evidence, evidence, { uFlow: flow });
    this.mipmap(evidence);
    const out = this.target(`complete${name}`, flow.w, flow.h, gl.RGBA16F, true);
    this.draw(this.complete, out, { uFlow: flow, uOther: other ?? flow, uEvidence: evidence, uCarry: carry });
    this.mipmap(out);
    return out;
  }

  private mipmap(t: Tex): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  private measure(flow: Tex): number {
    const { gl } = this;
    const out = this.target('extent', 32, 18, gl.RGBA32F);
    this.draw(this.extent, out, { uFlow: flow });
    const data = new Float32Array(32 * 18 * 4);
    gl.readPixels(0, 0, 32, 18, gl.RGBA, gl.FLOAT, data);
    let longest = 0;
    for (let i = 0; i < data.length; i += 4) longest = Math.max(longest, data[i]!);
    return longest;
  }

  /** Coarse-to-fine TV-L1 flow from `a` to `b`, in pixels of the finest level. */
  private flow(name: string, a: Tex[], b: Tex[], profile: Profile): Tex {
    const { gl } = this;
    let coarser: Tex | null = null;
    // The level closest to the size the exhaustive search is meant for.
    let searchAt = 0;
    a.forEach((t, i) => {
      if (Math.max(t.w, t.h) >= SEARCH_LEVEL * 0.7) searchAt = i;
    });
    for (let l = a.length - 1; l >= 0; l--) {
      const { w, h } = a[l]!;
      let u = this.target(`${name}:u${l}`, w, h, gl.RGBA16F);
      let uNext = this.target(`${name}:v${l}`, w, h, gl.RGBA16F);
      let p = this.target(`p${l}`, w, h, gl.RGBA16F);
      let pNext = this.target(`q${l}`, w, h, gl.RGBA16F);
      const warp = this.target(`w${l}`, w, h, gl.RGBA16F);
      const swap = () => ([u, uNext] = [uNext, u]);

      gl.clearColor(0, 0, 0, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, p.fbo);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (coarser) {
        this.draw(this.upsample, u, { uFlow: coarser, uRatio: [w / coarser.w, h / coarser.h] });
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, u.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      if (l === searchAt || l === searchAt + 1) {
        this.draw(this.search, uNext, { uA: a[l]!, uB: b[l]!, uFlow: u, uRadius: profile.searchRadius });
        swap();
        this.draw(this.median, uNext, { uFlow: u });
        swap();
      }
      if (l <= searchAt) {
        for (const step of PROPAGATE_STEPS) {
          this.draw(this.propagate, uNext, { uA: a[l]!, uB: b[l]!, uFlow: u, uStep: step });
          swap();
        }
      }
      for (let k = 0; k < profile.warps; k++) {
        this.draw(this.warp, warp, { uA: a[l]!, uB: b[l]!, uFlow: u });
        for (let i = 0; i < profile.iterations; i++) {
          this.draw(this.primal, uNext, {
            uFlow: u,
            uDual: p,
            uWarp: warp,
            uLambdaTheta: LAMBDA * THETA,
            uTheta: THETA,
          });
          swap();
          this.draw(this.dual, pNext, { uFlow: u, uDual: p, uWarp: warp, uTauTheta: TAU / THETA });
          [p, pNext] = [pNext, p];
        }
        this.draw(this.median, uNext, { uFlow: u });
        swap();
      }
      // Smoothing has the last word at every level but this one: what is thin
      // and moves on its own has to survive into the result.
      if (l === 0) {
        for (const step of [2, 1]) {
          this.draw(this.propagate, uNext, { uA: a[l]!, uB: b[l]!, uFlow: u, uStep: step });
          swap();
        }
        for (let i = 0; i < 2; i++) {
          this.draw(this.speckle, uNext, { uFlow: u, uA: a[l]! });
          swap();
        }
      }
      coarser = u;
    }
    return coarser!;
  }

  private throwFlow(flow: Tex, to: Tex, t: number): void {
    const { gl } = this;
    this.splat.use({ uFlow: flow, uT: t });
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, to.w, to.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.drawArrays(gl.POINTS, 0, flow.w * flow.h);
    gl.disable(gl.DEPTH_TEST);
  }
}

/** Whether a direct texture source has exactly the size the frame displays at. */
function sourceMatches(src: TexImageSource, w: number, h: number): boolean {
  if (typeof VideoFrame !== 'undefined' && src instanceof VideoFrame) {
    return src.displayWidth === w && src.displayHeight === h;
  }
  const s = src as { width: number; height: number };
  return s.width === w && s.height === h;
}

/** `w` x `h` scaled down so its long side fits `max`; never scaled up. */
function fitWithin(w: number, h: number, max: number): [number, number] {
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.max(2, Math.round(w * k)), Math.max(2, Math.round(h * k))];
}

function pyramidLevels(w: number, h: number): Level[] {
  const levels: Level[] = [{ w, h }];
  while (Math.min(w, h) / 2 >= MIN_LEVEL_SIDE) {
    w = Math.ceil(w / 2);
    h = Math.ceil(h / 2);
    levels.push({ w, h });
  }
  return levels;
}

let engine: MotionBlurEngine | null = null;
let unsupported = false;
let retryAfter = 0;
/** Same backoff as the colour pass: a hard failure must not be a per-frame cost. */
const REBUILD_BACKOFF_MS = 2000;

function getEngine(): MotionBlurEngine | null {
  if (engine || unsupported || performance.now() < retryAfter) return engine;
  if (typeof OffscreenCanvas === 'undefined') {
    unsupported = true;
    return null;
  }
  const canvas = new OffscreenCanvas(2, 2);
  const gl = canvas.getContext('webgl2', {
    premultipliedAlpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    // The picture is drawn again on every repaint of a paused frame.
    preserveDrawingBuffer: true,
  });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) {
    unsupported = true;
    return null;
  }
  // Same recovery as the colour pass: drop everything, rebuild on the next frame.
  const drop = () => {
    engine = null;
  };
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    drop();
  });
  canvas.addEventListener('webglcontextrestored', drop);
  engine = new MotionBlurEngine(gl, canvas);
  return engine;
}

/**
 * Render the exposure, or null when there is nothing to blur or no way to. The
 * canvas is reused by the next call on this thread: draw from it immediately.
 * It may be smaller than the source (see `PROFILES`), never differently shaped.
 */
export function renderMotionBlur(req: MotionBlurRequest): OffscreenCanvas | null {
  try {
    return getEngine()?.render(req) ?? null;
  } catch (err) {
    console.warn('[motion blur] pass failed, frame drawn as shot:', err);
    engine = null;
    retryAfter = performance.now() + REBUILD_BACKOFF_MS;
    return null;
  }
}
