import { show } from './nullable'
// Pure Zero-Dependency Cloudflare Worker 1200x630 PNG OG Card Renderer
// Uses SDF-antialiased 2D primitives, parametric curved-arc geometric typography,
// antialiased area-fill floor charts, PNG Sub-filter scanlines, IEEE CRC32,
// and standard Web Streams `CompressionStream('deflate')` (RFC 1950 zlib).
// Zero WASM, zero npm deps, < 35ms render latency, X / Twitterbot image/png compliant.

export const OG_WIDTH = 1200
export const OG_HEIGHT = 630

export type RGBA = readonly [number, number, number, number]

// ---------------------------------------------------------------------------
// Palette (Exact toroSOL Dark Arena HUD Theme)
// ---------------------------------------------------------------------------

const C_BG: RGBA = [7, 9, 15, 255]
const C_CARD_TOP: RGBA = [16, 22, 34, 245]
const C_CARD_BOT: RGBA = [11, 15, 24, 248]
const C_CARD_INNER: RGBA = [13, 18, 29, 250]
const C_BORDER: RGBA = [255, 255, 255, 26]
const C_BORDER_STRONG: RGBA = [255, 255, 255, 44]
const C_WHITE: RGBA = [248, 250, 252, 255]
const C_SLATE: RGBA = [166, 178, 198, 255]
const C_MUTED: RGBA = [108, 122, 146, 255]
const C_EMERALD: RGBA = [16, 185, 129, 255]
const C_MINT: RGBA = [52, 211, 153, 255]
const C_CRIMSON: RGBA = [255, 30, 66, 255]
const C_GOLD: RGBA = [251, 191, 36, 255]
const C_CYAN: RGBA = [56, 189, 248, 255]
const C_PURPLE: RGBA = [192, 132, 252, 255]

// ---------------------------------------------------------------------------
// Low-Level RGBA Pixel Surface & SDF Antialiased Primitives
// ---------------------------------------------------------------------------

class Surface {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array

  constructor(width = OG_WIDTH, height = OG_HEIGHT) {
    this.width = width
    this.height = height
    this.data = new Uint8Array(width * height * 4)
  }

  fillBackdrop(glowTopRight: RGBA, glowBotLeft: RGBA, glowCenter?: RGBA): void {
    const w = this.width
    const h = this.height
    const d = this.data
    const trX = w * 0.86
    const trY = h * 0.14
    const blX = w * 0.12
    const blY = h * 0.92
    const cX = w * 0.48
    const cY = h * 0.45

    for (let y = 0; y < h; y += 1) {
      const dy1 = (y - trY) / 480
      const dy2 = (y - blY) / 460
      const dy3 = (y - cY) / 420
      const gridY = y % 48 === 0
      const rowBase = y * w * 4
      for (let x = 0; x < w; x += 1) {
        const dx1 = (x - trX) / 620
        const dx2 = (x - blX) / 560
        const d1 = dx1 * dx1 + dy1 * dy1
        const d2 = dx2 * dx2 + dy2 * dy2
        const w1 = d1 < 1 ? (1 - d1) * (1 - d1) * (glowTopRight[3] / 255) : 0
        const w2 = d2 < 1 ? (1 - d2) * (1 - d2) * (glowBotLeft[3] / 255) : 0
        let w3 = 0
        if (glowCenter) {
          const dx3 = (x - cX) / 540
          const d3 = dx3 * dx3 + dy3 * dy3
          if (d3 < 1) w3 = (1 - d3) * (1 - d3) * (glowCenter[3] / 255)
        }

        let r = C_BG[0] + glowTopRight[0] * w1 + glowBotLeft[0] * w2 + (glowCenter ? glowCenter[0] * w3 : 0)
        let g = C_BG[1] + glowTopRight[1] * w1 + glowBotLeft[1] * w2 + (glowCenter ? glowCenter[1] * w3 : 0)
        let b = C_BG[2] + glowTopRight[2] * w1 + glowBotLeft[2] * w2 + (glowCenter ? glowCenter[2] * w3 : 0)

        if (gridY || x % 48 === 0) {
          r += 6
          g += 8
          b += 12
        }

        const idx = rowBase + x * 4
        d[idx] = r > 255 ? 255 : r
        d[idx + 1] = g > 255 ? 255 : g
        d[idx + 2] = b > 255 ? 255 : b
        d[idx + 3] = 255
      }
    }
  }

  blendPixel(x: number, y: number, r: number, g: number, b: number, alpha: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || alpha <= 0.002) return
    const idx = (y * this.width + x) * 4
    const a = alpha >= 1 ? 1 : alpha
    const inv = 1 - a
    const d = this.data
    d[idx] = Math.round(r * a + d[idx]! * inv)
    d[idx + 1] = Math.round(g * a + d[idx + 1]! * inv)
    d[idx + 2] = Math.round(b * a + d[idx + 2]! * inv)
    d[idx + 3] = 255
  }

  fillRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    colorTop: RGBA,
    colorBot?: RGBA,
    border?: RGBA,
    borderWidth = 1.2,
  ): void {
    const r = Math.min(radius, w * 0.5, h * 0.5)
    const x0 = Math.max(0, Math.floor(x - 2))
    const y0 = Math.max(0, Math.floor(y - 2))
    const x1 = Math.min(this.width - 1, Math.ceil(x + w + 2))
    const y1 = Math.min(this.height - 1, Math.ceil(y + h + 2))
    const cx = x + w * 0.5
    const cy = y + h * 0.5
    const hx = w * 0.5 - r
    const hy = h * 0.5 - r
    const cBot = colorBot ?? colorTop
    const aTop = colorTop[3] / 255
    const aBot = cBot[3] / 255
    const bAlpha = border ? border[3] / 255 : 0

    for (let py = y0; py <= y1; py += 1) {
      const t = h > 1 ? Math.max(0, Math.min(1, (py - y) / h)) : 0
      const fr = colorTop[0] + (cBot[0] - colorTop[0]) * t
      const fg = colorTop[1] + (cBot[1] - colorTop[1]) * t
      const fb = colorTop[2] + (cBot[2] - colorTop[2]) * t
      const fa = aTop + (aBot - aTop) * t
      const qy = Math.abs(py + 0.5 - cy) - hy
      for (let px = x0; px <= x1; px += 1) {
        const qx = Math.abs(px + 0.5 - cx) - hx
        const ox = qx > 0 ? qx : 0
        const oy = qy > 0 ? qy : 0
        const outside = Math.hypot(ox, oy)
        const inside = Math.min(Math.max(qx, qy), 0)
        const sdf = outside + inside - r

        if (sdf < 1.0) {
          const fillCov = sdf <= -0.5 ? 1 : sdf >= 0.5 ? 0 : 0.5 - sdf
          if (fillCov > 0 && fa > 0) {
            this.blendPixel(px, py, fr, fg, fb, fillCov * fa)
          }
          if (border && bAlpha > 0) {
            const bDist = Math.abs(sdf + borderWidth * 0.5) - borderWidth * 0.5
            const bCov = bDist <= -0.5 ? 1 : bDist >= 0.5 ? 0 : 0.5 - bDist
            if (bCov > 0) {
              this.blendPixel(px, py, border[0], border[1], border[2], bCov * bAlpha)
            }
          }
        }
      }
    }
  }

  fillCircle(cx: number, cy: number, radius: number, color: RGBA): void {
    const x0 = Math.max(0, Math.floor(cx - radius - 2))
    const y0 = Math.max(0, Math.floor(cy - radius - 2))
    const x1 = Math.min(this.width - 1, Math.ceil(cx + radius + 2))
    const y1 = Math.min(this.height - 1, Math.ceil(cy + radius + 2))
    const a = color[3] / 255
    for (let py = y0; py <= y1; py += 1) {
      const dy = py + 0.5 - cy
      for (let px = x0; px <= x1; px += 1) {
        const dx = px + 0.5 - cx
        const dist = Math.hypot(dx, dy) - radius
        if (dist < 0.7) {
          const cov = dist <= -0.6 ? 1 : dist >= 0.6 ? 0 : (0.6 - dist) / 1.2
          this.blendPixel(px, py, color[0], color[1], color[2], cov * a)
        }
      }
    }
  }

  fillGlowCircle(cx: number, cy: number, radius: number, color: RGBA): void {
    const x0 = Math.max(0, Math.floor(cx - radius))
    const y0 = Math.max(0, Math.floor(cy - radius))
    const x1 = Math.min(this.width - 1, Math.ceil(cx + radius))
    const y1 = Math.min(this.height - 1, Math.ceil(cy + radius))
    const invR = 1 / Math.max(1, radius)
    const a = color[3] / 255
    for (let py = y0; py <= y1; py += 1) {
      const dy = (py + 0.5 - cy) * invR
      for (let px = x0; px <= x1; px += 1) {
        const dx = (px + 0.5 - cx) * invR
        const d2 = dx * dx + dy * dy
        if (d2 < 1) {
          const falloff = (1 - d2) * (1 - d2)
          this.blendPixel(px, py, color[0], color[1], color[2], falloff * a)
        }
      }
    }
  }

  drawSegment(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    radius: number,
    color: RGBA,
    softness = 1.0,
  ): void {
    const pad = radius + softness + 1.5
    const minX = Math.max(0, Math.floor(Math.min(x1, x2) - pad))
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x1, x2) + pad))
    const minY = Math.max(0, Math.floor(Math.min(y1, y2) - pad))
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y1, y2) + pad))
    const vx = x2 - x1
    const vy = y2 - y1
    const lenSq = vx * vx + vy * vy
    const a = color[3] / 255

    for (let py = minY; py <= maxY; py += 1) {
      const uy = py + 0.5 - y1
      for (let px = minX; px <= maxX; px += 1) {
        const ux = px + 0.5 - x1
        let t = lenSq > 1e-6 ? (ux * vx + uy * vy) / lenSq : 0
        if (t < 0) t = 0
        else if (t > 1) t = 1
        const dx = ux - vx * t
        const dy = uy - vy * t
        const dist = Math.hypot(dx, dy) - radius
        if (dist < softness) {
          const cov = dist <= -softness ? 1 : (softness - dist) / (2 * softness)
          this.blendPixel(px, py, color[0], color[1], color[2], cov * a)
        }
      }
    }
  }

  drawHLineDashed(x0: number, x1: number, y: number, dash: number, gap: number, color: RGBA): void {
    const py = Math.round(y)
    const a = color[3] / 255
    const period = dash + gap
    for (let x = Math.round(x0); x <= Math.round(x1); x += 1) {
      if ((x - Math.round(x0)) % period < dash) {
        this.blendPixel(x, py, color[0], color[1], color[2], a)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Parametric Curved-Arc Geometric Vector Font (Smooth SDF Capsule Rasterizer)
// ---------------------------------------------------------------------------

type Pt = readonly [number, number]
interface GlyphDef {
  w: number
  strokes: readonly (readonly Pt[])[]
}

function arc(cx: number, cy: number, rx: number, ry: number, deg0: number, deg1: number, steps = 12): Pt[] {
  const pts: Pt[] = []
  const r0 = (deg0 * Math.PI) / 180
  const r1 = (deg1 * Math.PI) / 180
  for (let i = 0; i <= steps; i += 1) {
    const a = r0 + ((r1 - r0) * i) / steps
    pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry])
  }
  return pts
}

const GLYPHS: Record<string, GlyphDef> = {
  ' ': { w: 0.36, strokes: [] },
  '0': {
    w: 0.64,
    strokes: [
      [...arc(0.32, 0.28, 0.25, 0.25, 180, 360, 10), [0.57, 0.72], ...arc(0.32, 0.72, 0.25, 0.25, 0, 180, 10), [0.07, 0.28]],
      [[0.16, 0.80], [0.48, 0.20]],
    ],
  },
  '1': { w: 0.50, strokes: [[[0.14, 0.22], [0.30, 0.04], [0.30, 0.96]], [[0.14, 0.96], [0.46, 0.96]]] },
  '2': {
    w: 0.62,
    strokes: [[...arc(0.31, 0.27, 0.23, 0.23, 195, 390, 12), [0.08, 0.96], [0.55, 0.96]]],
  },
  '3': {
    w: 0.62,
    strokes: [
      [...arc(0.30, 0.26, 0.22, 0.22, 210, 450, 12)],
      [...arc(0.30, 0.73, 0.24, 0.24, -90, 165, 12)],
    ],
  },
  '4': {
    w: 0.64,
    strokes: [[[0.44, 0.96], [0.44, 0.04], [0.07, 0.66], [0.57, 0.66]]],
  },
  '5': {
    w: 0.62,
    strokes: [
      [[0.52, 0.04], [0.12, 0.04], [0.10, 0.46], ...arc(0.31, 0.69, 0.24, 0.27, -110, 165, 14)],
    ],
  },
  '6': {
    w: 0.63,
    strokes: [
      [...arc(0.34, 0.30, 0.25, 0.26, -35, -180, 10), [0.09, 0.70]],
      arc(0.32, 0.71, 0.23, 0.25, 0, 360, 16),
    ],
  },
  '7': { w: 0.60, strokes: [[[0.08, 0.04], [0.54, 0.04], [0.24, 0.96]]] },
  '8': {
    w: 0.63,
    strokes: [
      arc(0.315, 0.26, 0.21, 0.22, 0, 360, 16),
      arc(0.315, 0.72, 0.24, 0.24, 0, 360, 16),
    ],
  },
  '9': {
    w: 0.63,
    strokes: [
      arc(0.31, 0.29, 0.23, 0.25, 0, 360, 16),
      [[0.54, 0.30], ...arc(0.29, 0.70, 0.25, 0.26, 0, 145, 10)],
    ],
  },
  A: { w: 0.68, strokes: [[[0.06, 0.96], [0.34, 0.04], [0.62, 0.96]], [[0.16, 0.67], [0.52, 0.67]]] },
  B: {
    w: 0.64,
    strokes: [
      [[0.10, 0.96], [0.10, 0.04], [0.34, 0.04], ...arc(0.34, 0.26, 0.21, 0.22, -90, 90, 10), [0.10, 0.48]],
      [[0.34, 0.48], ...arc(0.35, 0.72, 0.23, 0.24, -90, 90, 10), [0.10, 0.96]],
    ],
  },
  C: { w: 0.64, strokes: [arc(0.35, 0.50, 0.27, 0.46, 38, 322, 18)] },
  D: {
    w: 0.66,
    strokes: [[[0.10, 0.96], [0.10, 0.04], [0.28, 0.04], ...arc(0.28, 0.50, 0.30, 0.46, -90, 90, 14), [0.10, 0.96]]],
  },
  E: { w: 0.58, strokes: [[[0.51, 0.04], [0.10, 0.04], [0.10, 0.96], [0.52, 0.96]], [[0.10, 0.48], [0.46, 0.48]]] },
  F: { w: 0.56, strokes: [[[0.50, 0.04], [0.10, 0.04], [0.10, 0.96]], [[0.10, 0.49], [0.45, 0.49]]] },
  G: {
    w: 0.68,
    strokes: [
      arc(0.36, 0.50, 0.28, 0.46, 20, 325, 18),
      [[0.36, 0.54], [0.62, 0.54], [0.62, 0.94]],
    ],
  },
  H: { w: 0.66, strokes: [[[0.10, 0.04], [0.10, 0.96]], [[0.56, 0.04], [0.56, 0.96]], [[0.10, 0.49], [0.56, 0.49]]] },
  I: { w: 0.34, strokes: [[[0.17, 0.04], [0.17, 0.96]], [[0.07, 0.04], [0.27, 0.04]], [[0.07, 0.96], [0.27, 0.96]]] },
  J: { w: 0.54, strokes: [[[0.44, 0.04], [0.44, 0.72], ...arc(0.25, 0.72, 0.19, 0.24, 0, 175, 10)]] },
  K: { w: 0.64, strokes: [[[0.10, 0.04], [0.10, 0.96]], [[0.56, 0.04], [0.10, 0.53], [0.58, 0.96]]] },
  L: { w: 0.55, strokes: [[[0.10, 0.04], [0.10, 0.96], [0.50, 0.96]]] },
  M: { w: 0.78, strokes: [[[0.09, 0.96], [0.09, 0.04], [0.39, 0.64], [0.69, 0.04], [0.69, 0.96]]] },
  N: { w: 0.68, strokes: [[[0.10, 0.96], [0.10, 0.04], [0.58, 0.96], [0.58, 0.04]]] },
  O: { w: 0.70, strokes: [arc(0.35, 0.50, 0.28, 0.46, 0, 360, 20)] },
  P: {
    w: 0.62,
    strokes: [[[0.10, 0.96], [0.10, 0.04], [0.33, 0.04], ...arc(0.33, 0.28, 0.22, 0.24, -90, 90, 12), [0.10, 0.52]]],
  },
  Q: {
    w: 0.70,
    strokes: [arc(0.35, 0.50, 0.28, 0.46, 0, 360, 20), [[0.42, 0.72], [0.64, 0.98]]],
  },
  R: {
    w: 0.64,
    strokes: [
      [[0.10, 0.96], [0.10, 0.04], [0.33, 0.04], ...arc(0.33, 0.27, 0.22, 0.23, -90, 90, 12), [0.10, 0.50]],
      [[0.34, 0.50], [0.57, 0.96]],
    ],
  },
  S: {
    w: 0.62,
    strokes: [
      [
        ...arc(0.31, 0.26, 0.22, 0.22, -25, -265, 12),
        ...arc(0.31, 0.72, 0.24, 0.24, -85, 165, 12),
      ],
    ],
  },
  T: { w: 0.60, strokes: [[[0.04, 0.04], [0.56, 0.04]], [[0.30, 0.04], [0.30, 0.96]]] },
  U: { w: 0.66, strokes: [[[0.10, 0.04], [0.10, 0.68], ...arc(0.33, 0.68, 0.23, 0.28, 180, 0, 12), [0.56, 0.04]]] },
  V: { w: 0.66, strokes: [[[0.06, 0.04], [0.33, 0.96], [0.60, 0.04]]] },
  W: { w: 0.86, strokes: [[[0.06, 0.04], [0.24, 0.96], [0.43, 0.34], [0.62, 0.96], [0.80, 0.04]]] },
  X: { w: 0.64, strokes: [[[0.08, 0.04], [0.56, 0.96]], [[0.56, 0.04], [0.08, 0.96]]] },
  Y: { w: 0.64, strokes: [[[0.06, 0.04], [0.32, 0.50], [0.58, 0.04]], [[0.32, 0.50], [0.32, 0.96]]] },
  Z: { w: 0.62, strokes: [[[0.08, 0.04], [0.54, 0.04], [0.08, 0.96], [0.55, 0.96]]] },
  // Lowercase geometric sans (clean x-height 0.34..0.96)
  a: {
    w: 0.58,
    strokes: [
      [...arc(0.28, 0.44, 0.20, 0.14, 210, 360, 8), [0.48, 0.96]],
      arc(0.28, 0.77, 0.20, 0.19, 0, 360, 14),
    ],
  },
  b: {
    w: 0.60,
    strokes: [[[0.10, 0.02], [0.10, 0.96]], arc(0.31, 0.65, 0.21, 0.31, -140, 140, 14)],
  },
  c: { w: 0.54, strokes: [arc(0.30, 0.65, 0.22, 0.31, 40, 320, 14)] },
  d: {
    w: 0.60,
    strokes: [[[0.50, 0.02], [0.50, 0.96]], arc(0.29, 0.65, 0.21, 0.31, 40, 320, 14)],
  },
  e: {
    w: 0.58,
    strokes: [[[0.09, 0.64], [0.50, 0.64], ...arc(0.29, 0.65, 0.21, 0.31, 0, -320, 16)]],
  },
  f: {
    w: 0.40,
    strokes: [[...arc(0.31, 0.16, 0.14, 0.14, -75, -180, 8), [0.17, 0.96]], [[0.06, 0.36], [0.35, 0.36]]],
  },
  g: {
    w: 0.58,
    strokes: [
      arc(0.29, 0.63, 0.20, 0.28, 0, 360, 14),
      [[0.49, 0.35], [0.49, 1.00], ...arc(0.29, 1.00, 0.20, 0.18, 0, 165, 10)],
    ],
  },
  h: {
    w: 0.58,
    strokes: [[[0.10, 0.02], [0.10, 0.96]], [[0.10, 0.56], ...arc(0.30, 0.56, 0.20, 0.22, 180, 360, 10), [0.50, 0.96]]],
  },
  i: { w: 0.26, strokes: [[[0.13, 0.36], [0.13, 0.96]], [[0.13, 0.12], [0.13, 0.15]]] },
  j: {
    w: 0.30,
    strokes: [[[0.18, 0.36], [0.18, 1.02], ...arc(0.08, 1.02, 0.10, 0.14, 0, 140, 8)], [[0.18, 0.12], [0.18, 0.15]]],
  },
  k: { w: 0.54, strokes: [[[0.10, 0.02], [0.10, 0.96]], [[0.48, 0.35], [0.10, 0.67], [0.50, 0.96]]] },
  l: { w: 0.26, strokes: [[[0.13, 0.02], [0.13, 0.96]]] },
  m: {
    w: 0.80,
    strokes: [
      [[0.09, 0.35], [0.09, 0.96]],
      [[0.09, 0.54], ...arc(0.25, 0.54, 0.16, 0.19, 180, 360, 8), [0.41, 0.96]],
      [[0.41, 0.54], ...arc(0.57, 0.54, 0.16, 0.19, 180, 360, 8), [0.73, 0.96]],
    ],
  },
  n: {
    w: 0.58,
    strokes: [[[0.10, 0.35], [0.10, 0.96]], [[0.10, 0.55], ...arc(0.30, 0.55, 0.20, 0.21, 180, 360, 10), [0.50, 0.96]]],
  },
  o: { w: 0.58, strokes: [arc(0.29, 0.65, 0.22, 0.31, 0, 360, 16)] },
  p: {
    w: 0.60,
    strokes: [[[0.10, 0.35], [0.10, 1.18]], arc(0.31, 0.65, 0.21, 0.31, -140, 140, 14)],
  },
  q: {
    w: 0.60,
    strokes: [[[0.50, 0.35], [0.50, 1.18]], arc(0.29, 0.65, 0.21, 0.31, 40, 320, 14)],
  },
  r: { w: 0.40, strokes: [[[0.10, 0.35], [0.10, 0.96]], [...arc(0.28, 0.54, 0.18, 0.19, 180, 295, 8)]] },
  s: {
    w: 0.52,
    strokes: [[...arc(0.26, 0.50, 0.17, 0.15, -20, -260, 10), ...arc(0.26, 0.80, 0.18, 0.16, -85, 165, 10)]],
  },
  t: { w: 0.42, strokes: [[[0.18, 0.10], [0.18, 0.82], ...arc(0.30, 0.82, 0.12, 0.14, 180, 95, 6)], [[0.06, 0.36], [0.36, 0.36]]] },
  u: {
    w: 0.58,
    strokes: [[[0.10, 0.35], [0.10, 0.74], ...arc(0.30, 0.74, 0.20, 0.22, 180, 0, 10), [0.50, 0.35], [0.50, 0.96]]],
  },
  v: { w: 0.54, strokes: [[[0.06, 0.35], [0.27, 0.96], [0.48, 0.35]]] },
  w: { w: 0.76, strokes: [[[0.06, 0.35], [0.20, 0.96], [0.38, 0.48], [0.56, 0.96], [0.70, 0.35]]] },
  x: { w: 0.54, strokes: [[[0.08, 0.35], [0.46, 0.96]], [[0.46, 0.35], [0.08, 0.96]]] },
  y: { w: 0.54, strokes: [[[0.06, 0.35], [0.27, 0.94]], [[0.48, 0.35], [0.16, 1.18]]] },
  z: { w: 0.52, strokes: [[[0.08, 0.35], [0.45, 0.35], [0.08, 0.96], [0.46, 0.96]]] },
  // Punctuation & Financial Symbols
  '+': { w: 0.58, strokes: [[[0.08, 0.52], [0.50, 0.52]], [[0.29, 0.26], [0.29, 0.78]]] },
  '-': { w: 0.46, strokes: [[[0.08, 0.54], [0.38, 0.54]]] },
  '.': { w: 0.26, strokes: [[[0.13, 0.92], [0.13, 0.96]]] },
  ',': { w: 0.28, strokes: [[[0.15, 0.90], [0.10, 1.08]]] },
  ':': { w: 0.28, strokes: [[[0.14, 0.36], [0.14, 0.40]], [[0.14, 0.88], [0.14, 0.92]]] },
  '/': { w: 0.46, strokes: [[[0.38, 0.04], [0.08, 0.96]]] },
  '|': { w: 0.28, strokes: [[[0.14, 0.02], [0.14, 0.98]]] },
  '%': {
    w: 0.78,
    strokes: [
      arc(0.19, 0.22, 0.13, 0.16, 0, 360, 12),
      [[0.64, 0.06], [0.14, 0.94]],
      arc(0.59, 0.78, 0.13, 0.16, 0, 360, 12),
    ],
  },
  '$': {
    w: 0.64,
    strokes: [
      [...arc(0.32, 0.30, 0.21, 0.19, -20, -265, 10), ...arc(0.32, 0.70, 0.22, 0.20, -85, 165, 10)],
      [[0.32, 0.00], [0.32, 1.02]],
    ],
  },
  '#': {
    w: 0.66,
    strokes: [
      [[0.24, 0.08], [0.16, 0.92]],
      [[0.50, 0.08], [0.42, 0.92]],
      [[0.08, 0.36], [0.58, 0.36]],
      [[0.06, 0.66], [0.56, 0.66]],
    ],
  },
  '(': { w: 0.34, strokes: [arc(0.32, 0.50, 0.20, 0.48, 120, 240, 10)] },
  ')': { w: 0.34, strokes: [arc(0.02, 0.50, 0.20, 0.48, -60, 60, 10)] },
  '&': {
    w: 0.68,
    strokes: [
      [[0.60, 0.94], [0.16, 0.34], ...arc(0.30, 0.22, 0.16, 0.18, 160, 380, 10), [0.14, 0.64], ...arc(0.30, 0.74, 0.20, 0.22, 160, 15, 10), [0.58, 0.54]],
    ],
  },
  '_': { w: 0.52, strokes: [[[0.04, 1.00], [0.48, 1.00]]] },
  '=': { w: 0.56, strokes: [[[0.08, 0.40], [0.48, 0.40]], [[0.08, 0.66], [0.48, 0.66]]] },
  '!': { w: 0.28, strokes: [[[0.14, 0.04], [0.14, 0.70]], [[0.14, 0.91], [0.14, 0.95]]] },
  '?': { w: 0.56, strokes: [[...arc(0.28, 0.24, 0.19, 0.20, 195, 420, 10), [0.28, 0.68]], [[0.28, 0.91], [0.28, 0.95]]] },
  '@': { w: 0.76, strokes: [arc(0.38, 0.50, 0.30, 0.44, 30, 355, 18), arc(0.38, 0.52, 0.14, 0.20, 0, 360, 12)] },
  '*': {
    w: 0.50,
    strokes: [
      [[0.25, 0.14], [0.25, 0.52]],
      [[0.09, 0.23], [0.41, 0.43]],
      [[0.41, 0.23], [0.09, 0.43]],
    ],
  },
  '>': { w: 0.52, strokes: [[[0.10, 0.22], [0.42, 0.52], [0.10, 0.82]]] },
  '<': { w: 0.52, strokes: [[[0.42, 0.22], [0.10, 0.52], [0.42, 0.82]]] },
}

function sanitizeText(raw: string): string {
  return String(raw ?? '')
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/[^\x20-\x7e]/g, '')
}

function measureTextWidth(text: string, size: number, letterSpacing = 0.08): number {
  const clean = sanitizeText(text)
  let total = 0
  for (let i = 0; i < clean.length; i += 1) {
    const g = GLYPHS[clean[i]!] ?? GLYPHS[clean[i]!.toUpperCase()] ?? GLYPHS[' ']!
    total += g.w * size
    if (i < clean.length - 1) total += letterSpacing * size
  }
  return total
}

function drawText(
  s: Surface,
  text: string,
  x: number,
  y: number,
  size: number,
  color: RGBA,
  opts?: { weight?: number; letterSpacing?: number; align?: 'left' | 'right' | 'center'; glow?: boolean },
): number {
  const clean = sanitizeText(text)
  const ls = opts?.letterSpacing ?? 0.08
  const w = measureTextWidth(clean, size, ls)
  let curX = x
  if (opts?.align === 'right') curX = x - w
  else if (opts?.align === 'center') curX = x - w * 0.5

  const weight = opts?.weight ?? 0.095
  const radius = Math.max(0.85, size * weight * 0.5)

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!
    const g = GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? GLYPHS[' ']!
    for (const stroke of g.strokes) {
      if (stroke.length === 0) continue
      if (stroke.length === 1) {
        const px = curX + stroke[0]![0] * size
        const py = y + stroke[0]![1] * size
        s.fillCircle(px, py, radius * 1.15, color)
        continue
      }
      for (let k = 0; k < stroke.length - 1; k += 1) {
        const ax = curX + stroke[k]![0] * size
        const ay = y + stroke[k]![1] * size
        const bx = curX + stroke[k + 1]![0] * size
        const by = y + stroke[k + 1]![1] * size
        if (opts?.glow) {
          s.drawSegment(ax, ay, bx, by, radius * 2.05, [color[0], color[1], color[2], 18], 2.0)
        }
        s.drawSegment(ax, ay, bx, by, radius, color, 0.85)
      }
    }
    curX += (g.w + ls) * size
  }
  return w
}

function drawPill(
  s: Surface,
  x: number,
  y: number,
  label: string,
  accent: RGBA,
  opts?: { fontSize?: number; padX?: number; height?: number; dot?: boolean; align?: 'left' | 'right' },
): number {
  const fontSize = opts?.fontSize ?? 15
  const padX = opts?.padX ?? 14
  const h = opts?.height ?? 32
  const dotSpace = opts?.dot ? 16 : 0
  const textW = measureTextWidth(label, fontSize, 0.09)
  const pillW = Math.ceil(textW + padX * 2 + dotSpace)
  const px = opts?.align === 'right' ? x - pillW : x

  s.fillRoundedRect(
    px,
    y,
    pillW,
    h,
    h * 0.5,
    [accent[0], accent[1], accent[2], 34],
    [accent[0], accent[1], accent[2], 18],
    [accent[0], accent[1], accent[2], 125],
    1.2,
  )
  if (opts?.dot) {
    s.fillGlowCircle(px + padX + 4, y + h * 0.5, 9, [accent[0], accent[1], accent[2], 110])
    s.fillCircle(px + padX + 4, y + h * 0.5, 4, accent)
  }
  drawText(s, label, px + padX + dotSpace, y + (h - fontSize) * 0.5, fontSize, accent, {
    weight: 0.11,
    letterSpacing: 0.09,
  })
  return pillW
}

function drawBullMark(s: Surface, x: number, y: number, size = 46): void {
  s.fillRoundedRect(
    x,
    y,
    size,
    size,
    12,
    [28, 12, 18, 255],
    [14, 10, 18, 255],
    [255, 30, 66, 155],
    1.5,
  )
  const cx = x + size * 0.5
  const cy = y + size * 0.55
  const sc = size / 64

  // Crimson curved bull horns + head shield
  s.drawSegment(cx - 19 * sc, cy - 16 * sc, cx - 10 * sc, cy - 5 * sc, 3.6 * sc, C_CRIMSON, 0.9)
  s.drawSegment(cx + 19 * sc, cy - 16 * sc, cx + 10 * sc, cy - 5 * sc, 3.6 * sc, C_CRIMSON, 0.9)
  s.drawSegment(cx - 10 * sc, cy - 5 * sc, cx, cy - 3 * sc, 4.4 * sc, C_CRIMSON, 0.9)
  s.drawSegment(cx + 10 * sc, cy - 5 * sc, cx, cy - 3 * sc, 4.4 * sc, C_CRIMSON, 0.9)
  s.drawSegment(cx - 11 * sc, cy - 3 * sc, cx - 7 * sc, cy + 9 * sc, 4.5 * sc, C_CRIMSON, 0.9)
  s.drawSegment(cx + 11 * sc, cy - 3 * sc, cx + 7 * sc, cy + 9 * sc, 4.5 * sc, C_CRIMSON, 0.9)
  s.drawSegment(cx - 7 * sc, cy + 9 * sc, cx, cy + 16 * sc, 4.2 * sc, C_CRIMSON, 0.9)
  s.drawSegment(cx + 7 * sc, cy + 9 * sc, cx, cy + 16 * sc, 4.2 * sc, C_CRIMSON, 0.9)
  s.fillCircle(cx, cy + 3 * sc, 9.5 * sc, C_CRIMSON)

  // Glowing gold eyes
  s.fillCircle(cx - 5.5 * sc, cy + 1 * sc, 2.7 * sc, C_GOLD)
  s.fillCircle(cx + 5.5 * sc, cy + 1 * sc, 2.7 * sc, C_GOLD)
}

function drawTopBar(
  s: Surface,
  badgeText: string,
  badgeColor: RGBA,
  routeLabel: string,
): void {
  drawBullMark(s, 44, 34, 46)
  drawText(s, 'toroSOL', 104, 41, 30, C_WHITE, { weight: 0.125, letterSpacing: 0.06 })
  drawPill(s, 274, 41, badgeText, badgeColor, { fontSize: 14, padX: 14, height: 32, dot: true })
  drawText(s, routeLabel, OG_WIDTH - 46, 48, 17, C_SLATE, {
    align: 'right',
    weight: 0.09,
    letterSpacing: 0.06,
  })
}

function drawKpiRow(
  s: Surface,
  tiles: readonly { label: string; value: string; sub?: string; accent?: RGBA }[],
  y = 486,
  h = 104,
): void {
  const marginX = 44
  const gap = 16
  const totalW = OG_WIDTH - marginX * 2
  const tileW = Math.floor((totalW - gap * (tiles.length - 1)) / tiles.length)

  for (let i = 0; i < tiles.length; i += 1) {
    const t = tiles[i]!
    const tx = marginX + i * (tileW + gap)
    const accent = t.accent ?? C_EMERALD
    s.fillRoundedRect(tx, y, tileW, h, 14, C_CARD_TOP, C_CARD_BOT, C_BORDER, 1.2)
    // Top micro accent bar
    s.fillRoundedRect(tx + 16, y + 1, 44, 3, 1.5, accent)
    drawText(s, t.label.toUpperCase(), tx + 18, y + 16, 13, C_MUTED, {
      weight: 0.11,
      letterSpacing: 0.10,
    })
    const valSize = t.value.length > 13 ? 22 : t.value.length > 10 ? 25 : 28
    drawText(s, t.value, tx + 18, y + 42, valSize, t.accent ?? C_WHITE, {
      weight: 0.125,
      letterSpacing: 0.04,
    })
    if (t.sub) {
      drawText(s, t.sub, tx + 18, y + 78, 13, C_SLATE, { weight: 0.085, letterSpacing: 0.05 })
    }
  }
}

function drawFloorChart(
  s: Surface,
  x: number,
  y: number,
  w: number,
  h: number,
  rawPoints: readonly number[],
  accent: RGBA,
  opts?: { title?: string; rightLabel?: string; bottomLeft?: string; bottomRight?: string; mini?: boolean },
): void {
  const mini = Boolean(opts?.mini)
  if (!mini) {
    s.fillRoundedRect(x, y, w, h, 18, C_CARD_TOP, C_CARD_BOT, C_BORDER_STRONG, 1.2)
  }

  const pts = rawPoints.filter((n) => Number.isFinite(n) && n > 0)
  if (pts.length < 2) {
    // No measured history: say so instead of drawing a curve.
    if (opts?.title) drawText(s, opts.title, x + 22, y + 20, 15, C_SLATE, { weight: 0.11, letterSpacing: 0.09 })
    if (!mini) drawText(s, 'HISTORY UNAVAILABLE', x + w * 0.5, y + h * 0.5 - 8, 16, C_MUTED, { align: 'center', weight: 0.11 })
    return
  }
  const series = pts

  let minV = series[0]!
  let maxV = series[0]!
  for (const v of series) {
    if (v < minV) minV = v
    if (v > maxV) maxV = v
  }
  const span = maxV - minV
  const padMin = span > 1e-9 ? minV - span * 0.14 : minV * 0.985
  const padMax = span > 1e-9 ? maxV + span * 0.12 : maxV * 1.015
  const effSpan = Math.max(1e-9, padMax - padMin)

  const gx0 = x + (mini ? 4 : 22)
  const gy0 = y + (mini ? 6 : 56)
  const gx1 = x + w - (mini ? 8 : 22)
  const gy1 = y + h - (mini ? 6 : 40)
  const gw = Math.max(10, gx1 - gx0)
  const gh = Math.max(10, gy1 - gy0)

  if (!mini) {
    if (opts?.title) {
      drawText(s, opts.title, x + 22, y + 20, 15, C_SLATE, { weight: 0.11, letterSpacing: 0.09 })
    }
    if (opts?.rightLabel) {
      drawText(s, opts.rightLabel, x + w - 22, y + 20, 16, accent, {
        align: 'right',
        weight: 0.12,
        letterSpacing: 0.06,
      })
    }
    for (let g = 0; g <= 2; g += 1) {
      const ly = gy0 + (gh * g) / 2
      s.drawHLineDashed(gx0, gx1, ly, 4, 6, [148, 163, 184, 34])
    }
  }

  // Compute chart polyline points
  const coords: Array<[number, number]> = []
  for (let i = 0; i < series.length; i += 1) {
    const px = gx0 + (gw * i) / (series.length - 1)
    const norm = (series[i]! - padMin) / effSpan
    const py = gy1 - norm * gh
    coords.push([px, py])
  }

  // Smooth vertical gradient area fill underneath curve
  const ix0 = Math.max(0, Math.floor(gx0))
  const ix1 = Math.min(s.width - 1, Math.ceil(gx1))
  const iy1 = Math.min(s.height - 1, Math.ceil(gy1))
  for (let px = ix0; px <= ix1; px += 1) {
    const u = ((px - gx0) / gw) * (series.length - 1)
    const idx = Math.max(0, Math.min(series.length - 2, Math.floor(u)))
    const frac = Math.max(0, Math.min(1, u - idx))
    const cy = coords[idx]![1] + (coords[idx + 1]![1] - coords[idx]![1]) * frac
    const startY = Math.max(0, Math.floor(cy))
    const colH = Math.max(1, gy1 - cy)
    for (let py = startY; py <= iy1; py += 1) {
      const depth = (py - cy) / colH
      if (depth < 0) continue
      const edgeFade = py === startY ? Math.max(0, Math.min(1, startY + 1 - cy)) : 1
      const alpha = (1 - depth) * (1 - depth) * (mini ? 0.24 : 0.30) * edgeFade
      s.blendPixel(px, py, accent[0], accent[1], accent[2], alpha)
    }
  }

  // Glowing curve stroke + core antialiased stroke
  const coreRadius = mini ? 1.45 : 2.2
  for (let i = 0; i < coords.length - 1; i += 1) {
    const [ax, ay] = coords[i]!
    const [bx, by] = coords[i + 1]!
    if (!mini) {
      s.drawSegment(ax, ay, bx, by, 6.0, [accent[0], accent[1], accent[2], 34], 2.5)
    }
    s.drawSegment(ax, ay, bx, by, coreRadius, accent, 0.9)
  }

  // Glowing live tip dot
  const [lx, ly] = coords[coords.length - 1]!
  if (mini) {
    s.fillCircle(lx, ly, 3.0, accent)
  } else {
    s.fillGlowCircle(lx, ly, 16, [accent[0], accent[1], accent[2], 125])
    s.fillCircle(lx, ly, 5.5, accent)
    s.fillCircle(lx, ly, 2.4, C_WHITE)
    if (opts?.bottomLeft) {
      drawText(s, opts.bottomLeft, x + 22, y + h - 26, 13, C_MUTED, { weight: 0.095 })
    }
    if (opts?.bottomRight) {
      drawText(s, opts.bottomRight, x + w - 22, y + h - 26, 13, C_SLATE, { align: 'right', weight: 0.095 })
    }
  }
}

// ---------------------------------------------------------------------------
// PNG Sub-Filter + Web Streams CompressionStream('deflate') + IEEE CRC32
// ---------------------------------------------------------------------------

const PNG_SIG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    tbl[n] = c >>> 0
  }
  return tbl
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length, false)
  chunk[4] = type.charCodeAt(0)
  chunk[5] = type.charCodeAt(1)
  chunk[6] = type.charCodeAt(2)
  chunk[7] = type.charCodeAt(3)
  chunk.set(data, 8)
  const crc = crc32(chunk.subarray(4, 8 + data.length))
  view.setUint32(8 + data.length, crc, false)
  return chunk
}

async function compressZlibDeflate(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate')
  const writer = cs.writable.getWriter()
  const writePromise = writer.write(raw as unknown as BufferSource).then(() => writer.close())
  const reader = cs.readable.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      parts.push(value)
      total += value.byteLength
    }
  }
  await writePromise
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.byteLength
  }
  return out
}

export async function encodePngRgba(
  rgba: Uint8Array,
  width = OG_WIDTH,
  height = OG_HEIGHT,
): Promise<Uint8Array> {
  const rowBytes = width * 4
  const scanlines = new Uint8Array(height * (1 + rowBytes))

  // PNG Filter Type 1 (Sub): encodes horizontal deltas for compact fast DEFLATE
  for (let y = 0; y < height; y += 1) {
    const dstRow = y * (1 + rowBytes)
    const srcRow = y * rowBytes
    scanlines[dstRow] = 1
    for (let i = 0; i < 4; i += 1) {
      scanlines[dstRow + 1 + i] = rgba[srcRow + i]!
    }
    for (let i = 4; i < rowBytes; i += 1) {
      scanlines[dstRow + 1 + i] = (rgba[srcRow + i]! - rgba[srcRow + i - 4]!) & 0xff
    }
  }

  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width, false)
  ihdrView.setUint32(4, height, false)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const compressed = await compressZlibDeflate(scanlines)
  const ihdrChunk = makePngChunk('IHDR', ihdr)
  const idatChunk = makePngChunk('IDAT', compressed)
  const iendChunk = makePngChunk('IEND', new Uint8Array(0))

  const png = new Uint8Array(PNG_SIG.length + ihdrChunk.length + idatChunk.length + iendChunk.length)
  let off = 0
  png.set(PNG_SIG, off); off += PNG_SIG.length
  png.set(ihdrChunk, off); off += ihdrChunk.length
  png.set(idatChunk, off); off += idatChunk.length
  png.set(iendChunk, off)
  return png
}

// ---------------------------------------------------------------------------
// Formatting Helpers
// ---------------------------------------------------------------------------

// The card font has no em dash, so unknown values are drawn as '--'.
const num = (v: number | null, fmt: (n: number) => string): string => show(v, fmt, '--')

function fmtCompactUsd(usd: number | null): string {
  if (usd === null) return '--'
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00'
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(2)}M`
  if (usd >= 10_000) return `$${(usd / 1_000).toFixed(1)}K`
  if (usd >= 1_000) return `$${usd.toLocaleString('en-US', { maximumFractionDigits: 0 })}`
  return `$${usd.toFixed(2)}`
}

function fmtGain(pct: number | null): string {
  if (pct === null) return '--'
  const safe = Number.isFinite(pct) ? pct : 0
  const sign = safe >= 0 ? '+' : ''
  return `${sign}${safe.toFixed(safe >= 100 ? 1 : 2)}%`
}

function shortAddr(addr: string): string {
  if (!addr) return 'SOLANA'
  if (addr.length <= 12) return addr
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`
}

// ---------------------------------------------------------------------------
// 7 Dynamic Live Route Card Renderers (1200x630 RGBA -> PNG)
// ---------------------------------------------------------------------------

export interface ArenaOgData {
  navSol: number | null
  navUsd: number | null
  gainPct: number | null
  tvlSol: number | null
  vol24hUsd: number | null
  rigsCount: number | null
  activePools: number | null
  burntToroSol: number | null
  burnsIndexedOnly?: boolean
  transferFeeBps: number | null
  sparkline: number[]
}

export async function renderArenaOgPng(data: ArenaOgData): Promise<Uint8Array> {
  const s = new Surface()
  s.fillBackdrop([16, 185, 129, 70], [255, 30, 66, 56], [251, 191, 36, 18])
  drawTopBar(s, 'THE UNDYING BULL', C_CRIMSON, 'torosol.fun')

  // Left hero column
  drawText(s, 'UP-ONLY SOL FLOOR', 46, 124, 17, C_EMERALD, { weight: 0.115, letterSpacing: 0.12 })
  drawText(s, fmtGain(data.gainPct), 44, 158, 102, C_MINT, {
    weight: 0.135,
    letterSpacing: 0.03,
    glow: true,
  })
  drawText(
    s,
    `${num(data.navSol, (n) => n.toFixed(4))} SOL / toroSOL   |   ${fmtCompactUsd(data.navUsd)} USD`,
    48,
    284,
    22,
    C_WHITE,
    { weight: 0.095, letterSpacing: 0.04 },
  )
  drawText(
    s,
    'Sanctum SP12tWFx LST. 0% Direct NAV Mint. Up-Only Floor.',
    48,
    324,
    15,
    C_SLATE,
    { weight: 0.085, letterSpacing: 0.04 },
  )

  let px = 48
  px += drawPill(s, px, 376, '0% NAV MINT', C_EMERALD, { fontSize: 14, height: 34 }) + 12
  px += drawPill(s, px, 376, `MOSTAGGRO ${num(data.transferFeeBps, String)}BP`, C_GOLD, { fontSize: 14, height: 34 }) + 12
  drawPill(s, px, 376, `${num(data.rigsCount, String)}+ ORCA RIGS`, C_CYAN, { fontSize: 14, height: 34 })

  // Right live floor curve card
  drawFloorChart(s, 646, 114, 510, 340, data.sparkline, C_EMERALD, {
    title: 'OBSERVED NAV HISTORY',
    rightLabel: `${num(data.navSol, (n) => n.toFixed(4))} SOL`,
    bottomLeft: 'FIRST OBSERVED',
    bottomRight: 'LATEST OBSERVED',
  })

  drawKpiRow(s, [
    { label: 'TOTAL VALUE LOCKED', value: `${num(data.tvlSol, (n) => n.toFixed(2))} SOL`, sub: '100% Native Staked' },
    { label: 'KINGMAKER RIGS', value: `${num(data.rigsCount, String)}+ RIGS`, sub: `${num(data.activePools, String)} Active Pools`, accent: C_GOLD },
    { label: data.burnsIndexedOnly ? 'INDEXED toroSOL BURNS' : 'BURNT toroSOL', value: num(data.burntToroSol, (n) => n.toFixed(2)), sub: data.burnsIndexedOnly ? 'Indexed Events Only' : 'Permanent Floor Lift', accent: C_CRIMSON },
    { label: '24H POOL VOLUME', value: fmtCompactUsd(data.vol24hUsd), sub: 'SOL / toroSOL on-chain', accent: C_CYAN },
  ])

  return encodePngRgba(s.data)
}

export interface ExploreOgAsset {
  symbol: string
  badge: string
  badgeTone: 'emerald' | 'gold' | 'cyan' | 'crimson'
  floorText: string
  gainPct: number | null
  feeBps: number | null
  sparkline: number[]
}

export interface ExploreOgData {
  assets: ExploreOgAsset[]
  totalLaunches: number
  totalRigs: number | null
  orcaConfigs: number | null
}

function toneToColor(tone: ExploreOgAsset['badgeTone']): RGBA {
  if (tone === 'gold') return C_GOLD
  if (tone === 'cyan') return C_CYAN
  if (tone === 'crimson') return C_CRIMSON
  return C_EMERALD
}

export async function renderExploreOgPng(data: ExploreOgData): Promise<Uint8Array> {
  const s = new Surface()
  s.fillBackdrop([16, 185, 129, 64], [56, 189, 248, 48], [251, 191, 36, 16])
  drawTopBar(s, 'EXPLORE LEADERBOARD', C_EMERALD, 'torosol.fun/explore')

  drawText(s, 'LIVE UP-ONLY ASSETS', 46, 102, 34, C_WHITE, { weight: 0.13, letterSpacing: 0.05 })
  drawPill(
    s,
    OG_WIDTH - 46,
    102,
    `${data.totalLaunches} LIVE LAUNCHES  |  ${num(data.totalRigs, String)}+ RIGS`,
    C_GOLD,
    { fontSize: 14, height: 34, align: 'right', dot: true },
  )

  const rows = data.assets.slice(0, 4)
  const startY = 156
  const rowH = 92
  const rowGap = 12

  for (let i = 0; i < rows.length; i += 1) {
    const a = rows[i]!
    const ry = startY + i * (rowH + rowGap)
    const accent = toneToColor(a.badgeTone)
    s.fillRoundedRect(44, ry, OG_WIDTH - 88, rowH, 16, C_CARD_TOP, C_CARD_BOT, C_BORDER_STRONG, 1.2)
    s.fillRoundedRect(45, ry + 14, 4, rowH - 28, 2, accent)

    // Rank circle
    s.fillCircle(86, ry + rowH * 0.5, 18, [accent[0], accent[1], accent[2], 42])
    drawText(s, `#${i + 1}`, 86, ry + rowH * 0.5 - 9, 18, accent, { align: 'center', weight: 0.13 })

    // Symbol + badge
    drawText(s, a.symbol, 122, ry + 20, 26, C_WHITE, { weight: 0.13, letterSpacing: 0.04 })
    drawPill(s, 122, ry + 54, a.badge, accent, { fontSize: 12, height: 24, padX: 10 })
    drawText(s, `${show(a.feeBps, String, '--')} BP T22 FEE`, 262, ry + 59, 13, C_MUTED, { weight: 0.10, letterSpacing: 0.06 })

    // Live floor + gain
    drawText(s, 'LIVE FLOOR', 520, ry + 18, 12, C_MUTED, { weight: 0.11, letterSpacing: 0.10 })
    drawText(s, a.floorText, 520, ry + 42, 23, C_WHITE, { weight: 0.115, letterSpacing: 0.04 })

    drawText(s, fmtGain(a.gainPct), 942, ry + 27, 36, C_MINT, {
      align: 'right',
      weight: 0.135,
      letterSpacing: 0.03,
      glow: i === 0,
    })

    // Mini sparkline
    drawFloorChart(s, 968, ry + 16, 168, 60, a.sparkline, accent, { mini: true })
  }

  // Footer strip
  s.fillRoundedRect(44, 574, OG_WIDTH - 88, 36, 10, C_CARD_INNER, C_CARD_INNER, C_BORDER, 1)
  drawText(
    s,
    `0% WRAP MINT   |   ${num(data.orcaConfigs, String)} ORCA CONFIGS   |   60/40 AUTO-POL   |   BURNT-toroSOL SINK`,
    OG_WIDTH * 0.5,
    585,
    14,
    C_SLATE,
    { align: 'center', weight: 0.10, letterSpacing: 0.09 },
  )

  return encodePngRgba(s.data)
}

export interface TokenOgData {
  mint: string
  symbol: string
  name: string
  badge: string
  badgeTone: 'emerald' | 'gold' | 'cyan' | 'crimson'
  floorText: string
  stackedText: string
  gainPct: number | null
  feeBps: number | null
  tvlText: string
  preset: string
  sparkline: number[]
}

export async function renderTokenOgPng(data: TokenOgData): Promise<Uint8Array> {
  const accent = toneToColor(data.badgeTone)
  const s = new Surface()
  s.fillBackdrop([accent[0], accent[1], accent[2], 74], [255, 30, 66, 46], [16, 185, 129, 20])
  drawTopBar(s, data.badge, accent, `torosol.fun/token/${shortAddr(data.mint)}`)

  const symSize = data.symbol.length > 10 ? 44 : 54
  drawText(s, data.symbol, 46, 114, symSize, C_WHITE, { weight: 0.135, letterSpacing: 0.04 })
  drawPill(s, 46, 180, shortAddr(data.mint), C_SLATE, { fontSize: 13, height: 28, padX: 12 })
  drawText(s, data.name.slice(0, 34), 192, 187, 16, C_SLATE, { weight: 0.09, letterSpacing: 0.04 })

  drawText(s, fmtGain(data.gainPct), 44, 234, 92, C_MINT, {
    weight: 0.135,
    letterSpacing: 0.03,
    glow: true,
  })
  drawText(s, `${data.floorText}   |   ${data.stackedText}`, 48, 348, 21, C_WHITE, {
    weight: 0.10,
    letterSpacing: 0.04,
  })

  let px = 48
  px += drawPill(s, px, 392, data.preset.toUpperCase(), accent, { fontSize: 14, height: 32 }) + 12
  drawPill(s, px, 392, `${show(data.feeBps, String, '--')} BP T22 BURN`, C_EMERALD, { fontSize: 14, height: 32 })

  drawFloorChart(s, 646, 114, 510, 340, data.sparkline, accent, {
    title: `${data.symbol} FLOOR CLIMB`,
    rightLabel: fmtGain(data.gainPct),
    bottomLeft: 'ON-CHAIN VERIFIED',
    bottomRight: data.floorText,
  })

  drawKpiRow(s, [
    { label: 'LIVE FLOOR', value: data.floorText, sub: 'Deterministic Backing', accent: C_MINT },
    { label: 'COMPOUNDING', value: data.stackedText, sub: 'Up-Only Multiplier', accent },
    { label: 'TRANSFER FEE', value: `${show(data.feeBps, String, '--')} BP`, sub: 'Auto Harvest & Burn', accent: C_GOLD },
    { label: 'TVL / ENGINE', value: data.tvlText, sub: data.preset, accent: C_CYAN },
  ])

  return encodePngRgba(s.data)
}

export interface PortfolioOgHolding {
  symbol: string
  balanceText: string
  valueText: string
  pct: number
  colorHex?: string
}

export interface PortfolioOgData {
  wallet: string
  totalValueSol: number | null
  totalValueUsd: number | null
  autoGainSol: number | null
  autoGainPct: number | null
  holderRank: number | null
  totalHolders: number
  holderTier: string
  burnsCount: number
  cranksCount: number
  holdings: PortfolioOgHolding[]
}

const HOLDING_COLORS: readonly RGBA[] = [C_GOLD, C_EMERALD, C_CYAN, C_PURPLE, C_CRIMSON]

export async function renderPortfolioOgPng(data: PortfolioOgData): Promise<Uint8Array> {
  const s = new Surface()
  s.fillBackdrop([251, 191, 36, 62], [16, 185, 129, 54], [255, 30, 66, 20])
  const short = data.wallet ? shortAddr(data.wallet) : 'WALLET INSPECTOR'
  drawTopBar(s, 'LIVE PORTFOLIO', C_GOLD, data.wallet ? `torosol.fun/portfolio/${short}` : 'torosol.fun/portfolio')

  // Left hero column
  let px = 46
  px += drawPill(s, px, 114, short, C_WHITE, { fontSize: 16, height: 34, padX: 16 }) + 12
  drawPill(s, px, 114, data.holderTier.toUpperCase(), C_GOLD, { fontSize: 14, height: 34, dot: true })

  drawText(s, 'TOTAL FLOOR VALUE', 48, 174, 15, C_MUTED, { weight: 0.115, letterSpacing: 0.12 })
  const heroUsd = data.totalValueUsd !== null && data.totalValueUsd > 0 ? fmtCompactUsd(data.totalValueUsd) : `${num(data.totalValueSol, (n) => n.toFixed(2))} SOL`
  drawText(s, heroUsd, 44, 204, 92, C_WHITE, { weight: 0.135, letterSpacing: 0.03, glow: true })

  drawText(
    s,
    `${num(data.totalValueSol, (n) => n.toFixed(4))} SOL FLOOR   |   ${num(data.autoGainSol, (n) => `+${n.toFixed(4)}`)} SOL AUTO GAIN`,
    48,
    318,
    20,
    C_MINT,
    { weight: 0.105, letterSpacing: 0.04 },
  )
  drawText(
    s,
    'Every toro* holding compounds automatically from 24/7 arb fees.',
    48,
    356,
    14,
    C_SLATE,
    { weight: 0.085, letterSpacing: 0.04 },
  )

  const rankBadge = data.holderRank ? `RANK #${data.holderRank} OF ${data.totalHolders}` : `${data.totalHolders} LIVE HOLDERS`
  let bx = 48
  bx += drawPill(s, bx, 398, rankBadge, C_EMERALD, { fontSize: 14, height: 32 }) + 12
  drawPill(s, bx, 398, `AUTO GAIN ${fmtGain(data.autoGainPct)}`, C_CYAN, { fontSize: 14, height: 32 })

  // Right holdings allocation card
  const cx = 646
  const cy = 114
  const cw = 510
  const ch = 340
  s.fillRoundedRect(cx, cy, cw, ch, 18, C_CARD_TOP, C_CARD_BOT, C_BORDER_STRONG, 1.2)
  drawText(s, 'ON-CHAIN HOLDINGS', cx + 22, cy + 20, 15, C_SLATE, { weight: 0.11, letterSpacing: 0.10 })
  drawText(s, `${data.holdings.length} ASSETS`, cx + cw - 22, cy + 20, 15, C_GOLD, {
    align: 'right',
    weight: 0.115,
    letterSpacing: 0.08,
  })

  const topHoldings = data.holdings.slice(0, 4)
  if (topHoldings.length === 0) {
    drawText(s, 'NO LIVE HOLDINGS FOUND', cx + cw * 0.5, cy + 150, 20, C_MUTED, {
      align: 'center',
      weight: 0.11,
    })
    drawText(s, 'Mint toroSOL at 0% NAV on torosol.fun', cx + cw * 0.5, cy + 188, 15, C_SLATE, {
      align: 'center',
      weight: 0.09,
    })
  } else {
    const barY0 = cy + 62
    const stepY = 66
    for (let i = 0; i < topHoldings.length; i += 1) {
      const hItem = topHoldings[i]!
      const by = barY0 + i * stepY
      const col = HOLDING_COLORS[i % HOLDING_COLORS.length]!
      drawText(s, hItem.symbol, cx + 22, by, 19, C_WHITE, { weight: 0.125 })
      const symEndX = cx + 22 + measureTextWidth(hItem.symbol, 19, 0.05)
      const balanceX = Math.max(cx + 188, Math.ceil(symEndX + 18))
      drawText(s, hItem.balanceText, balanceX, by + 3, 15, C_SLATE, { weight: 0.09 })
      drawText(s, hItem.valueText, cx + cw - 22, by, 18, col, { align: 'right', weight: 0.12 })

      // Bar track + fill
      const trackW = cw - 44
      const fillW = Math.max(8, Math.round((trackW * Math.max(0, Math.min(100, hItem.pct))) / 100))
      s.fillRoundedRect(cx + 22, by + 32, trackW, 12, 6, [255, 255, 255, 16])
      s.fillRoundedRect(cx + 22, by + 32, fillW, 12, 6, col, [col[0], col[1], col[2], 190])
    }
  }

  drawKpiRow(s, [
    { label: 'FLOOR VALUE', value: `${num(data.totalValueSol, (n) => n.toFixed(3))} SOL`, sub: fmtCompactUsd(data.totalValueUsd), accent: C_WHITE },
    { label: 'AUTO FLOOR GAIN', value: `${num(data.autoGainSol, (n) => `+${n.toFixed(3)}`)} SOL`, sub: `${fmtGain(data.autoGainPct)} vs Plain SOL`, accent: C_MINT },
    { label: 'HOLDER RANK', value: data.holderRank ? `#${data.holderRank}` : 'OBSERVER', sub: data.holderTier, accent: C_GOLD },
    { label: 'BURNS & CRANKS', value: `${data.burnsCount + data.cranksCount}`, sub: `${data.burnsCount} Burns / ${data.cranksCount} Cranks`, accent: C_CRIMSON },
  ])

  return encodePngRgba(s.data)
}

export interface FleetOgData {
  toroRigs: number | null
  activePools: number | null
  orcaConfigs: number | null
  kbiScore: number | null
  protoRakePct: number | null
  totalFills: number | null
  detonations: number | null
  snipeRatePct: number | null
  navSol: number | null
  sparkline: number[]
}

export async function renderFleetOgPng(data: FleetOgData): Promise<Uint8Array> {
  const s = new Surface()
  s.fillBackdrop([255, 30, 66, 66], [251, 191, 36, 52], [16, 185, 129, 24])
  drawTopBar(s, 'KINGMAKER FLEET', C_CRIMSON, 'torosol.fun/fleet')

  drawText(s, '24/7 ARB INDUCTION ENGINE', 46, 124, 17, C_GOLD, { weight: 0.115, letterSpacing: 0.12 })
  drawText(s, `${num(data.toroRigs, String)}+ RIGS`, 44, 158, 96, C_WHITE, { weight: 0.135, letterSpacing: 0.03, glow: true })
  drawText(
    s,
    `${num(data.activePools, String)} Pools  |  ${num(data.orcaConfigs, String)} Configs  |  ${num(data.protoRakePct, String)}% Proto25`,
    48,
    278,
    19,
    C_MINT,
    { weight: 0.10, letterSpacing: 0.04 },
  )
  drawText(
    s,
    'MostAggro 250bp -> 2bp flash-detonation feeds up-only NAV.',
    48,
    316,
    15,
    C_SLATE,
    { weight: 0.085, letterSpacing: 0.04 },
  )

  let px = 48
  px += drawPill(s, px, 372, `KBI ${num(data.kbiScore, (n) => n.toFixed(1))}`, C_EMERALD, { fontSize: 14, height: 34 }) + 12
  px += drawPill(s, px, 372, `${num(data.snipeRatePct, (n) => n.toFixed(1))}% SNIPE RATE`, C_GOLD, { fontSize: 14, height: 34 }) + 12
  drawPill(s, px, 372, `${num(data.protoRakePct, String)}% PROTO25`, C_CRIMSON, { fontSize: 14, height: 34 })

  drawFloorChart(s, 646, 114, 510, 340, data.sparkline, C_GOLD, {
    title: 'FLEET NAV VELOCITY',
    rightLabel: `${num(data.navSol, (n) => n.toFixed(4))} SOL`,
    bottomLeft: 'CONTINUOUS ARB CAPTURE',
    bottomRight: `${num(data.activePools, String)} LIVE POOLS`,
  })

  drawKpiRow(s, [
    { label: 'ARB FILLS', value: num(data.totalFills, (n) => n.toLocaleString('en-US')), sub: 'Verified Mainnet Swaps', accent: C_MINT },
    { label: 'DETONATIONS', value: num(data.detonations, (n) => n.toLocaleString('en-US')), sub: '2bp Flash Windows', accent: C_CRIMSON },
    { label: 'PROTO25 RAKE', value: `${num(data.protoRakePct, String)}%`, sub: `${num(data.orcaConfigs, String)} Controlled Configs`, accent: C_GOLD },
    { label: 'LIVE FLOOR NAV', value: `${num(data.navSol, (n) => n.toFixed(4))} SOL`, sub: `KBI ${num(data.kbiScore, (n) => n.toFixed(1))} / 100`, accent: C_CYAN },
  ])

  return encodePngRgba(s.data)
}

export interface LaunchpadOgData {
  mode: 'create' | 'router'
  totalLaunches: number | null
  topFloorGainPct: number | null
  topSymbol: string
  activePools: number | null
  navSol: number | null
}

export async function renderLaunchpadOrRouterOgPng(data: LaunchpadOgData): Promise<Uint8Array> {
  const isCreate = data.mode === 'create'
  const accent = isCreate ? C_GOLD : C_CYAN
  const s = new Surface()
  s.fillBackdrop([accent[0], accent[1], accent[2], 66], [16, 185, 129, 48], [255, 30, 66, 20])
  drawTopBar(
    s,
    isCreate ? 'ANCHOR V2 LAUNCHPAD' : 'PERMISSIONLESS ROUTER',
    accent,
    isCreate ? 'torosol.fun/create' : 'torosol.fun/router',
  )

  drawText(
    s,
    isCreate ? '1-CLICK ATOMIC LAUNCHPAD' : 'ZERO-REGISTRY ATOMIC ROUTER',
    46,
    124,
    17,
    accent,
    { weight: 0.115, letterSpacing: 0.12 },
  )
  drawText(s, isCreate ? 'LAUNCH UP-ONLY' : '0% NAV ROUTE', 44, 162, 68, C_WHITE, {
    weight: 0.135,
    letterSpacing: 0.03,
    glow: true,
  })
  drawText(
    s,
    isCreate
      ? 'Deploy StakePool T22 LSTs or PR #694 Appreciating Wrappers.'
      : 'Route WSOL, StakePool LSTs, toroSOL & Recursive Wraps.',
    48,
    264,
    16,
    C_SLATE,
    { weight: 0.09, letterSpacing: 0.04 },
  )
  drawText(
    s,
    isCreate
      ? '0% Wrap Mint. PDA-Owned 60/40 Auto-POL. Burnt-toroSOL Sink.'
      : `Exact post-T22-fee quotes across Orca pools in 1x 4KB TxV1.`,
    48,
    300,
    15,
    C_SLATE,
    { weight: 0.085, letterSpacing: 0.04 },
  )

  let px = 48
  px += drawPill(s, px, 366, '1x 4KB TX V1 (0x81)', C_EMERALD, { fontSize: 14, height: 34 }) + 12
  px += drawPill(s, px, 366, '0% WRAP MINT', accent, { fontSize: 14, height: 34 }) + 12
  drawPill(s, px, 366, 'MOSTAGGRO', C_CRIMSON, { fontSize: 14, height: 34 })

  // Right visual spotlight panel
  const cx = 740
  const cy = 114
  const cw = 416
  const ch = 340
  s.fillRoundedRect(cx, cy, cw, ch, 18, C_CARD_TOP, C_CARD_BOT, C_BORDER_STRONG, 1.2)
  drawText(
    s,
    isCreate ? 'LIVE PROTOCOL SNAPSHOT' : 'LIVE ROUTE GRAPH',
    cx + 22,
    cy + 22,
    15,
    C_SLATE,
    { weight: 0.11, letterSpacing: 0.10 },
  )

  const nodes = isCreate
    ? [
        { k: 'PROGRAM ID', v: '62c8kgj1...AiHm', c: C_GOLD },
        { k: 'TOP FLOOR ASSET', v: `${data.topSymbol} ${fmtGain(data.topFloorGainPct)}`, c: C_MINT },
        { k: 'WRAP MINT FEE', v: '0.00% (FREE)', c: C_CYAN },
        { k: 'AUTO-POL SPLIT', v: '60% BURN / 40% LP', c: C_CRIMSON },
      ]
    : [
        { k: 'LEG 1  SOL -> toroSOL', v: '0% DIRECT MINT', c: C_MINT },
        { k: 'LEG 2  USDC -> toroUSDC', v: '0% WRAP MINT', c: C_CYAN },
        { k: 'LEG 3  toroUSDC -> toro2USDC', v: 'STACKED x2', c: C_GOLD },
        { k: 'WIRE FORMAT', v: '0x81 TX V1 <= 4KB', c: C_PURPLE },
      ]

  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i]!
    const ny = cy + 62 + i * 64
    s.fillRoundedRect(cx + 18, ny, cw - 36, 52, 12, C_CARD_INNER, C_CARD_INNER, C_BORDER, 1)
    s.fillRoundedRect(cx + 19, ny + 10, 4, 32, 2, n.c)
    drawText(s, n.k, cx + 34, ny + 8, 12, C_MUTED, { weight: 0.105, letterSpacing: 0.08 })
    drawText(s, n.v, cx + 34, ny + 26, 17, n.c, { weight: 0.12, letterSpacing: 0.04 })
  }

  drawKpiRow(s, [
    { label: 'LIVE LAUNCHES', value: `${num(data.totalLaunches, String)} ASSETS`, sub: '100% On-Chain Verified', accent: C_GOLD },
    { label: 'TOP LIVE FLOOR', value: fmtGain(data.topFloorGainPct), sub: `${data.topSymbol} (${num(data.navSol, (n) => n.toFixed(4))} SOL)`, accent: C_MINT },
    { label: 'WRAP / MINT FEE', value: '0.00%', sub: 'Zero Entry Slippage', accent: C_CYAN },
    { label: 'ACTIVE POOLS', value: `${num(data.activePools, String)} POOLS`, sub: 'Permissionless Routing', accent: C_CRIMSON },
  ])

  return encodePngRgba(s.data)
}

// ---------------------------------------------------------------------------
// 1:1 640x640 Solana Actions v2.2 / Dialect Blink Card (logo + headline metric + action label)
// ---------------------------------------------------------------------------

export const BLINK_CARD_SIZE = 640

export interface BlinkCardData {
  accentRgb: readonly [number, number, number]
  sparkline: readonly number[]
  /** Big headline, e.g. `toroSOL` or a launched token symbol. */
  title: string
  /** Action label rendered as a top-right pill and bottom CTA bar, e.g. `BUY`, `SWAP`, `CRANK`, `LAUNCH`. */
  actionLabel: string
  /** Live floor gain percent vs 1.0 SOL genesis (e.g. 147.2). Omit to hide the gain metric. */
  gainPct?: number
  /** Secondary metric line, e.g. `FLOOR 2.4721 SOL`. */
  subline?: string
  /** Short CTA caption under the action bar, e.g. `0% MINT FEE`. */
  caption?: string
}

export async function renderBlinkCardPng(data: BlinkCardData): Promise<Uint8Array> {
  const W = BLINK_CARD_SIZE
  const H = BLINK_CARD_SIZE
  const [ar, ag, ab] = data.accentRgb
  const accent: RGBA = [ar, ag, ab, 255]
  const s = new Surface(W, H)
  // Compact backdrop: dark base + one soft accent glow quantized into 4-level bands (long runs keep
  // the DEFLATE stream small so the 640x640 card stays < 100 KB) + subtle 64px grid.
  {
    const d = s.data
    const gx = W * 0.82
    const gy = H * 0.18
    for (let y = 0; y < H; y += 1) {
      const dy = (y - gy) / 520
      const gridY = y % 64 === 0
      for (let x = 0; x < W; x += 1) {
        const dx = (x - gx) / 560
        const d2 = dx * dx + dy * dy
        const glow = d2 < 1 ? Math.round((1 - d2) * (1 - d2) * 16) / 16 * 0.26 : 0
        const grid = gridY || x % 64 === 0 ? 6 : 0
        const i = (y * W + x) * 4
        d[i] = Math.min(255, Math.round(C_BG[0] + ar * glow + grid))
        d[i + 1] = Math.min(255, Math.round(C_BG[1] + ag * glow + grid))
        d[i + 2] = Math.min(255, Math.round(C_BG[2] + ab * glow + grid + 2))
        d[i + 3] = 255
      }
    }
  }

  // Top bar: bull mark + wordmark + action pill
  drawBullMark(s, 36, 34, 56)
  drawText(s, 'torosol.fun', 106, 50, 24, C_WHITE, { weight: 0.12, letterSpacing: 0.05 })
  const action = sanitizeText(data.actionLabel).toUpperCase().slice(0, 12) || 'OPEN'
  drawPill(s, W - 36, 44, action, accent, { fontSize: 18, height: 38, padX: 16, align: 'right', dot: true })

  // Headline title (auto-shrinks to fit 568px)
  const title = sanitizeText(data.title).slice(0, 18) || 'toroSOL'
  let titleSize = 64
  while (titleSize > 30 && measureTextWidth(title, titleSize, 0.04) > W - 72) titleSize -= 2
  drawText(s, title, 38, 128, titleSize, C_WHITE, { weight: 0.135, letterSpacing: 0.04 })

  // Headline metric: live floor gain
  let metricBottom = 128 + titleSize + 12
  if (typeof data.gainPct === 'number' && Number.isFinite(data.gainPct)) {
    drawText(s, 'FLOOR GAIN', 40, metricBottom + 6, 16, C_SLATE, { weight: 0.11, letterSpacing: 0.12 })
    const gainText = fmtGain(data.gainPct)
    let gainSize = 92
    while (gainSize > 44 && measureTextWidth(gainText, gainSize, 0.03) > W - 76) gainSize -= 2
    drawText(s, gainText, 36, metricBottom + 32, gainSize, C_MINT, {
      weight: 0.135,
      letterSpacing: 0.03,
      glow: true,
    })
    metricBottom += 32 + gainSize + 10
  }
  if (data.subline) {
    drawText(s, sanitizeText(data.subline).slice(0, 34), 40, metricBottom + 4, 22, C_WHITE, {
      weight: 0.1,
      letterSpacing: 0.04,
    })
  }

  // Live floor sparkline
  drawFloorChart(s, 36, 404, W - 72, 110, [...data.sparkline], accent, { mini: true })

  // Bottom CTA bar
  s.fillRoundedRect(36, 532, W - 72, 72, 18, [ar, ag, ab, 64], [ar, ag, ab, 36], [ar, ag, ab, 170], 1.6)
  drawText(s, action, W * 0.5, 546, 30, C_WHITE, { align: 'center', weight: 0.14, letterSpacing: 0.12 })
  if (data.caption) {
    drawText(s, sanitizeText(data.caption).toUpperCase().slice(0, 40), W * 0.5, 582, 13, C_SLATE, {
      align: 'center',
      weight: 0.1,
      letterSpacing: 0.1,
    })
  }

  // Posterize RGB to 64 levels/channel (visually lossless on this dark palette) so smooth gradients
  // collapse into long DEFLATE runs, keeping every Blink card comfortably < 100 KB.
  {
    const d = s.data
    for (let i = 0; i < d.length; i += 4) {
      d[i] = d[i]! & 0xfc
      d[i + 1] = d[i + 1]! & 0xfc
      d[i + 2] = d[i + 2]! & 0xfc
    }
  }

  return encodePngRgba(s.data, W, H)
}
