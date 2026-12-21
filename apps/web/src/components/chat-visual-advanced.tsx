"use client";

import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import {
  compileMathExpr2D,
  compileParametricExpr,
  niceTicks,
  numericDerivative,
  numericGradient2D,
} from "@/core/math-eval";
import {
  buildInitialParamState,
  clamp,
  cleanExprText,
  cleanShortText,
  DEFAULT_VECTOR_TONES,
  formatCompact,
  normalizeTone,
  parseDomain,
  parseVisualParams,
  readFiniteNum,
  type VisualParamSpec,
  type VisualTone,
} from "./chat-visual-shared";
import {
  exprToTex,
  manimSmooth,
  phaseProgress,
  useManimPlayback,
  VisualTex,
  type StageMode,
} from "./visual-katex";
import styles from "./chat-visual.module.css";

export const CONTOUR_PLOT_RECT = {
  svgW: 580,
  svgH: 348,
  padL: 52,
  padR: 22,
  padT: 20,
  padB: 40,
  plotW: 580 - 52 - 22,
  plotH: 348 - 20 - 40,
};

export type ContourPointSpec = {
  x: number;
  y: number;
  label?: string;
};

export type ContourVisual = {
  type: "contour";
  title: string;
  expr: string;
  xDomain: [number, number];
  yDomain: [number, number];
  xLabel: string;
  yLabel: string;
  showGradientField: boolean;
  points?: ContourPointSpec[];
  params?: VisualParamSpec[];
};

export type TransformVectorSpec = {
  label: string;
  dx: number;
  dy: number;
  tone?: VisualTone;
};

export type Transform2DVisual = {
  type: "transform2d";
  title: string;
  matrix: [[number, number], [number, number]];
  vectors?: TransformVectorSpec[];
  showEigen: boolean;
};

export type ParametricVisual = {
  type: "parametric";
  title: string;
  xExpr: string;
  yExpr: string;
  tDomain: [number, number];
  xLabel: string;
  yLabel: string;
  showVelocity: boolean;
  params?: VisualParamSpec[];
};

export function parseContourVisual(candidate: Record<string, unknown>, title: string): ContourVisual | null {
  const rawExpr = candidate.expr ?? candidate.fn ?? candidate.formula;
  if (typeof rawExpr !== "string") return null;
  const expr = cleanExprText(rawExpr);
  if (!expr) return null;
  const params = parseVisualParams(candidate.params);
  const paramNames = params?.map((p) => p.name) ?? [];
  if (!compileMathExpr2D(expr, paramNames)) return null;

  const rawXDomain = candidate.xDomain ?? candidate.xRange ?? candidate.domain;
  let xDomain: [number, number] = [-3, 3];
  if (rawXDomain !== undefined && rawXDomain !== null) {
    const parsed = parseDomain(rawXDomain);
    if (!parsed) return null;
    xDomain = parsed;
  }

  const rawYDomain = candidate.yDomain ?? candidate.yRange ?? rawXDomain;
  let yDomain: [number, number] = [-3, 3];
  if (rawYDomain !== undefined && rawYDomain !== null) {
    const parsed = parseDomain(rawYDomain);
    if (!parsed) return null;
    yDomain = parsed;
  }

  const xLabel = cleanShortText(candidate.xLabel) ?? "x";
  const yLabel = cleanShortText(candidate.yLabel) ?? "y";
  const showGradientField = candidate.showGradientField !== false;

  let points: ContourPointSpec[] | undefined;
  if (Array.isArray(candidate.points)) {
    const valid: ContourPointSpec[] = [];
    for (const entry of candidate.points.slice(0, 8)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      const x = readFiniteNum(item.x);
      const y = readFiniteNum(item.y);
      if (x === undefined || y === undefined) continue;
      valid.push({ x, y, label: cleanShortText(item.label) });
    }
    if (valid.length > 0) points = valid;
  }

  return {
    type: "contour",
    title,
    expr,
    xDomain,
    yDomain,
    xLabel,
    yLabel,
    showGradientField,
    points,
    params,
  };
}

export function parseTransform2DVisual(candidate: Record<string, unknown>, title: string): Transform2DVisual | null {
  if (!Array.isArray(candidate.matrix) || candidate.matrix.length !== 2) return null;
  const row0 = candidate.matrix[0];
  const row1 = candidate.matrix[1];
  if (!Array.isArray(row0) || !Array.isArray(row1) || row0.length !== 2 || row1.length !== 2) return null;
  const a = readFiniteNum(row0[0], 100);
  const b = readFiniteNum(row0[1], 100);
  const c = readFiniteNum(row1[0], 100);
  const d = readFiniteNum(row1[1], 100);
  if (a === undefined || b === undefined || c === undefined || d === undefined) return null;

  let vectors: TransformVectorSpec[] | undefined;
  if (Array.isArray(candidate.vectors)) {
    const parsedVecs: TransformVectorSpec[] = [];
    for (const entry of candidate.vectors.slice(0, 6)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      const label = cleanShortText(item.label ?? item.name);
      const dx = readFiniteNum(item.dx, 100);
      const dy = readFiniteNum(item.dy, 100);
      if (!label || dx === undefined || dy === undefined) continue;
      if (Math.hypot(dx, dy) <= 1e-9) continue;
      parsedVecs.push({ label, dx, dy, tone: normalizeTone(item.tone) });
    }
    if (parsedVecs.length > 0) vectors = parsedVecs;
  }

  return {
    type: "transform2d",
    title,
    matrix: [
      [a, b],
      [c, d],
    ],
    vectors,
    showEigen: candidate.showEigen !== false,
  };
}

export function parseParametricVisual(candidate: Record<string, unknown>, title: string): ParametricVisual | null {
  const rawX = candidate.xExpr ?? candidate.x ?? candidate.fx;
  const rawY = candidate.yExpr ?? candidate.y ?? candidate.fy;
  if (typeof rawX !== "string" || typeof rawY !== "string") return null;
  const xExpr = cleanExprText(rawX);
  const yExpr = cleanExprText(rawY);
  if (!xExpr || !yExpr) return null;
  const params = parseVisualParams(candidate.params);
  const paramNames = params?.map((p) => p.name) ?? [];
  if (!compileParametricExpr(xExpr, paramNames) || !compileParametricExpr(yExpr, paramNames)) return null;

  const rawDomain = candidate.tDomain ?? candidate.tRange ?? candidate.domain;
  let tDomain: [number, number] = [0, 6.28];
  if (rawDomain !== undefined && rawDomain !== null) {
    const parsed = parseDomain(rawDomain);
    if (!parsed) return null;
    tDomain = parsed;
  }

  return {
    type: "parametric",
    title,
    xExpr,
    yExpr,
    tDomain,
    xLabel: cleanShortText(candidate.xLabel) ?? "x",
    yLabel: cleanShortText(candidate.yLabel) ?? "y",
    showVelocity: candidate.showVelocity !== false,
    params,
  };
}

function heatRgb(t: number, stageMode: StageMode): [number, number, number] {
  const u = clamp(t, 0, 1);
  const stops: Array<[number, number, number]> =
    stageMode === "cinema"
      ? [
          [26, 46, 108],
          [22, 128, 148],
          [62, 180, 132],
          [235, 192, 68],
          [226, 96, 82],
        ]
      : [
          [44, 79, 148],
          [26, 148, 138],
          [116, 194, 106],
          [234, 182, 58],
          [212, 86, 66],
        ];
  const scaled = u * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const [r1, g1, b1] = stops[idx];
  const [r2, g2, b2] = stops[idx + 1];
  return [
    Math.round(r1 + (r2 - r1) * frac),
    Math.round(g1 + (g2 - g1) * frac),
    Math.round(b1 + (b2 - b1) * frac),
  ];
}

function heatColor(t: number, stageMode: StageMode, shadeFactor = 1): string {
  const [r, g, b] = heatRgb(t, stageMode);
  const f = clamp(shadeFactor, 0.35, 1.3);
  return `rgb(${clamp(Math.round(r * f), 0, 255)}, ${clamp(Math.round(g * f), 0, 255)}, ${clamp(Math.round(b * f), 0, 255)})`;
}

function pickInitialProbe(
  fn2d: (x: number, y: number, params?: Record<string, number>) => number,
  xDomain: [number, number],
  yDomain: [number, number],
  points: ContourPointSpec[] | undefined,
  params: Record<string, number>,
): { x: number; y: number } {
  const [xMin, xMax] = xDomain;
  const [yMin, yMax] = yDomain;
  const fallback = {
    x: xMin + 0.68 * (xMax - xMin),
    y: yMin + 0.62 * (yMax - yMin),
  };
  const candidate = points?.[0];
  if (candidate) {
    const g = numericGradient2D(fn2d, candidate.x, candidate.y, params);
    if (Number.isFinite(Math.hypot(g.fx, g.fy)) && Math.hypot(g.fx, g.fy) > 1e-4) {
      return { x: clamp(candidate.x, xMin, xMax), y: clamp(candidate.y, yMin, yMax) };
    }
  }
  return fallback;
}

export function ContourPlot({
  visual,
  svgRef,
  stageMode = "cinema",
  onBackdropCanvas,
}: {
  visual: ContourVisual;
  svgRef?: RefObject<SVGSVGElement | null>;
  stageMode?: StageMode;
  onBackdropCanvas?: (canvas: HTMLCanvasElement | null) => void;
}) {
  const clipId = useId();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [paramValues, setParamValues] = useState<Record<string, number>>(() =>
    buildInitialParamState(visual.params),
  );
  const [viewMode, setViewMode] = useState<"2d" | "3d">("2d");
  const [azimuth, setAzimuth] = useState(0.68);
  const [elevation, setElevation] = useState(0.56);
  const [draggingProbe, setDraggingProbe] = useState(false);
  const dragging3d = useRef<{ x: number; y: number; az: number; el: number } | null>(null);
  const playback = useManimPlayback(2600);

  const fn2d = useMemo(
    () => compileMathExpr2D(visual.expr, visual.params?.map((p) => p.name) ?? []),
    [visual.expr, visual.params],
  );

  const [xMin, xMax] = visual.xDomain;
  const [yMin, yMax] = visual.yDomain;

  const [probe, setProbe] = useState<{ x: number; y: number }>(() => {
    if (!fn2d) return { x: (xMin + xMax) * 0.5, y: (yMin + yMax) * 0.5 };
    return pickInitialProbe(fn2d, visual.xDomain, visual.yDomain, visual.points, buildInitialParamState(visual.params));
  });

  const probeEval = useMemo(() => {
    if (!fn2d) return null;
    const z = fn2d(probe.x, probe.y, paramValues);
    const grad = numericGradient2D(fn2d, probe.x, probe.y, paramValues);
    const mag = Math.hypot(grad.fx, grad.fy);
    return { x: probe.x, y: probe.y, z, grad, mag };
  }, [probe, fn2d, paramValues]);

  const fieldData = useMemo(() => {
    if (!fn2d) return null;
    const isoCols = 36;
    const isoRows = 28;
    const dx = (xMax - xMin) / isoCols;
    const dy = (yMax - yMin) / isoRows;
    const finiteZ: number[] = [];
    const nodeZ: number[][] = [];

    for (let j = 0; j <= isoRows; j += 1) {
      const y = yMin + j * dy;
      const row: number[] = [];
      for (let i = 0; i <= isoCols; i += 1) {
        const x = xMin + i * dx;
        const z = fn2d(x, y, paramValues);
        row.push(z);
        if (Number.isFinite(z) && Math.abs(z) <= 1e5) {
          finiteZ.push(z);
        }
      }
      nodeZ.push(row);
    }

    finiteZ.sort((a, b) => a - b);
    const zMin = finiteZ.length ? finiteZ[Math.floor(finiteZ.length * 0.03)] : -1;
    const zMax = finiteZ.length ? finiteZ[Math.floor(finiteZ.length * 0.97)] : 1;
    const zSpan = Math.max(zMax - zMin, 1e-4);

    // Marching-squares isolines grouped into 8 contour levels.
    const isoSegments: Array<{ level: number; norm: number; x1: number; y1: number; x2: number; y2: number }> = [];
    const numLevels = 8;
    for (let l = 1; l <= numLevels; l += 1) {
      const norm = l / (numLevels + 1);
      const level = zMin + norm * zSpan;
      for (let j = 0; j < isoRows; j += 1) {
        for (let i = 0; i < isoCols; i += 1) {
          const z00 = nodeZ[j][i];
          const z10 = nodeZ[j][i + 1];
          const z11 = nodeZ[j + 1][i + 1];
          const z01 = nodeZ[j + 1][i];
          if (![z00, z10, z11, z01].every(Number.isFinite)) continue;
          const crossings: Array<{ x: number; y: number }> = [];
          const interp = (a: number, b: number, ax: number, ay: number, bx: number, by: number) => {
            if ((a < level && b >= level) || (b < level && a >= level)) {
              const t = (level - a) / (b - a);
              crossings.push({ x: ax + t * (bx - ax), y: ay + t * (by - ay) });
            }
          };
          const x0 = xMin + i * dx;
          const x1 = xMin + (i + 1) * dx;
          const y0 = yMin + j * dy;
          const y1 = yMin + (j + 1) * dy;
          interp(z00, z10, x0, y0, x1, y0);
          interp(z10, z11, x1, y0, x1, y1);
          interp(z11, z01, x1, y1, x0, y1);
          interp(z01, z00, x0, y1, x0, y0);
          if (crossings.length >= 2) {
            isoSegments.push({
              level,
              norm,
              x1: crossings[0].x,
              y1: crossings[0].y,
              x2: crossings[1].x,
              y2: crossings[1].y,
            });
          }
        }
      }
    }

    const gradArrows: Array<{ x: number; y: number; ux: number; uy: number; mag: number }> = [];
    if (visual.showGradientField) {
      const gxCount = 8;
      const gyCount = 6;
      for (let gy = 0; gy < gyCount; gy += 1) {
        const y = yMin + ((gy + 0.5) / gyCount) * (yMax - yMin);
        for (let gx = 0; gx < gxCount; gx += 1) {
          const x = xMin + ((gx + 0.5) / gxCount) * (xMax - xMin);
          const g = numericGradient2D(fn2d, x, y, paramValues);
          const mag = Math.hypot(g.fx, g.fy);
          if (Number.isFinite(mag) && mag > 1e-6) {
            gradArrows.push({ x, y, ux: g.fx / mag, uy: g.fy / mag, mag });
          }
        }
      }
    }

    return { zMin, zMax, zSpan, isoSegments, gradArrows };
  }, [fn2d, xMin, xMax, yMin, yMax, paramValues, visual.showGradientField]);

  // Smooth high-resolution Canvas2D heatmap drawn strictly on the client.
  useEffect(() => {
    if (viewMode !== "2d" || !fn2d || !fieldData || typeof document === "undefined") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    const image = ctx.createImageData(w, h);
    const data = image.data;
    const alpha = stageMode === "cinema" ? 152 : 108;

    for (let py = 0; py < h; py += 1) {
      const y = yMax - ((py + 0.5) / h) * (yMax - yMin);
      for (let px = 0; px < w; px += 1) {
        const x = xMin + ((px + 0.5) / w) * (xMax - xMin);
        const z = fn2d(x, y, paramValues);
        const offset = (py * w + px) * 4;
        if (!Number.isFinite(z)) {
          data[offset + 3] = 0;
          continue;
        }
        const norm = (z - fieldData.zMin) / fieldData.zSpan;
        const [r, g, b] = heatRgb(norm, stageMode);
        data[offset] = r;
        data[offset + 1] = g;
        data[offset + 2] = b;
        data[offset + 3] = alpha;
      }
    }
    ctx.putImageData(image, 0, 0);
  }, [viewMode, fn2d, fieldData, xMin, xMax, yMin, yMax, paramValues, stageMode]);

  useEffect(() => {
    onBackdropCanvas?.(viewMode === "2d" ? canvasRef.current : null);
    return () => onBackdropCanvas?.(null);
  }, [viewMode, onBackdropCanvas]);

  const surface3d = useMemo(() => {
    if (!fn2d || !fieldData) return null;
    const meshN = 22;
    const xSpan = Math.max(xMax - xMin, 1e-4);
    const ySpan = Math.max(yMax - yMin, 1e-4);
    const cosAz = Math.cos(azimuth);
    const sinAz = Math.sin(azimuth);
    const cosEl = Math.cos(elevation);
    const sinEl = Math.sin(elevation);

    const project = (nx: number, ny: number, nz: number) => {
      const rx = nx * cosAz - ny * sinAz;
      const ry = nx * sinAz + ny * cosAz;
      const sx = CONTOUR_PLOT_RECT.svgW * 0.5 + rx * 148;
      const sy = CONTOUR_PLOT_RECT.svgH * 0.52 - (nz * cosEl - ry * sinEl) * 116;
      return { sx, sy, depth: ry };
    };

    const gridPts: Array<Array<{ nx: number; ny: number; nz: number; sx: number; sy: number; normZ: number; valid: boolean }>> = [];
    for (let j = 0; j <= meshN; j += 1) {
      const row: Array<{ nx: number; ny: number; nz: number; sx: number; sy: number; normZ: number; valid: boolean }> = [];
      const y = yMin + (j / meshN) * ySpan;
      const ny = ((y - yMin) / ySpan - 0.5) * 1.65;
      for (let i = 0; i <= meshN; i += 1) {
        const x = xMin + (i / meshN) * xSpan;
        const nx = ((x - xMin) / xSpan - 0.5) * 1.65;
        const z = fn2d(x, y, paramValues);
        const normZ = Number.isFinite(z)
          ? clamp((z - fieldData.zMin) / fieldData.zSpan, 0, 1)
          : 0.5;
        const nz = (normZ - 0.5) * 1.15;
        const projected = project(nx, ny, nz);
        row.push({ nx, ny, nz, sx: projected.sx, sy: projected.sy, normZ, valid: Number.isFinite(z) });
      }
      gridPts.push(row);
    }

    const light = [-0.45, -0.55, 0.72];
    const lightNorm = Math.hypot(light[0], light[1], light[2]);
    const lx = light[0] / lightNorm;
    const ly = light[1] / lightNorm;
    const lz = light[2] / lightNorm;

    const quads: Array<{ points: string; fill: string; depth: number }> = [];
    for (let j = 0; j < meshN; j += 1) {
      for (let i = 0; i < meshN; i += 1) {
        const p00 = gridPts[j][i];
        const p10 = gridPts[j][i + 1];
        const p11 = gridPts[j + 1][i + 1];
        const p01 = gridPts[j + 1][i];
        if (!p00.valid || !p10.valid || !p11.valid || !p01.valid) continue;
        const ux = p10.nx - p00.nx;
        const uy = p10.ny - p00.ny;
        const uz = p10.nz - p00.nz;
        const vx = p01.nx - p00.nx;
        const vy = p01.ny - p00.ny;
        const vz = p01.nz - p00.nz;
        let nxv = uy * vz - uz * vy;
        let nyv = uz * vx - ux * vz;
        let nzv = ux * vy - uy * vx;
        const nLen = Math.hypot(nxv, nyv, nzv) || 1;
        nxv /= nLen;
        nyv /= nLen;
        nzv /= nLen;
        if (nzv < 0) {
          nxv = -nxv;
          nyv = -nyv;
          nzv = -nzv;
        }
        const diffuse = Math.max(0, nxv * lx + nyv * ly + nzv * lz);
        const shadeFactor = 0.58 + 0.55 * diffuse;
        const avgZ = (p00.normZ + p10.normZ + p11.normZ + p01.normZ) * 0.25;
        const cx = (p00.nx + p11.nx) * 0.5;
        const cy = (p00.ny + p11.ny) * 0.5;
        const depth = cx * sinAz + cy * cosAz;
        quads.push({
          points: `${p00.sx.toFixed(1)},${p00.sy.toFixed(1)} ${p10.sx.toFixed(1)},${p10.sy.toFixed(1)} ${p11.sx.toFixed(1)},${p11.sy.toFixed(1)} ${p01.sx.toFixed(1)},${p01.sy.toFixed(1)}`,
          fill: heatColor(avgZ, stageMode, shadeFactor),
          depth,
        });
      }
    }
    quads.sort((a, b) => b.depth - a.depth);

    const axes3d = {
      origin: project(0, 0, -0.58),
      xEnd: project(0.95, 0, -0.58),
      yEnd: project(0, 0.95, -0.58),
      zEnd: project(0, 0, 0.72),
    };
    return { quads, axes3d };
  }, [fn2d, fieldData, xMin, xMax, yMin, yMax, azimuth, elevation, paramValues, stageMode]);

  if (!fieldData || !fn2d) return null;

  const { svgW: SVG_W, svgH: SVG_H, padL: PAD_L, padT: PAD_T, plotW, plotH } = CONTOUR_PLOT_RECT;
  const mapX = (x: number) => PAD_L + ((x - xMin) / (xMax - xMin)) * plotW;
  const mapY = (y: number) => PAD_T + ((yMax - y) / (yMax - yMin)) * plotH;
  const xTicks = niceTicks(xMin, xMax, 6);
  const yTicks = niceTicks(yMin, yMax, 5);

  const heatmapPhase = phaseProgress(playback.progress, 0.0, 0.35);
  const contourPhase = phaseProgress(playback.progress, 0.15, 0.62);
  const fieldPhase = phaseProgress(playback.progress, 0.45, 0.85);
  const probePhase = phaseProgress(playback.progress, 0.62, 1.0);

  const updateProbeFromEvent = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const sx = ((event.clientX - rect.left) / rect.width) * SVG_W;
    const sy = ((event.clientY - rect.top) / rect.height) * SVG_H;
    const mx = xMin + (clamp(sx - PAD_L, 0, plotW) / plotW) * (xMax - xMin);
    const my = yMax - (clamp(sy - PAD_T, 0, plotH) / plotH) * (yMax - yMin);
    setProbe({ x: mx, y: my });
  };

  const probePx = mapX(probe.x);
  const probePy = mapY(probe.y);
  const probeGeom = (() => {
    if (!probeEval || !Number.isFinite(probeEval.mag) || probeEval.mag <= 1e-6) return null;
    const gx = probeEval.grad.fx / probeEval.mag;
    const gy = probeEval.grad.fy / probeEval.mag;
    const ux = gx;
    const uy = -gy;
    const tx = -uy;
    const ty = ux;
    const arrowLen = clamp(34 + Math.log1p(probeEval.mag) * 14, 36, 78) * probePhase;
    const ex = probePx + ux * arrowLen;
    const ey = probePy + uy * arrowLen;
    const head = 9;
    const hw = 4.6;
    const shaftEndX = ex - ux * Math.min(head * 0.8, arrowLen);
    const shaftEndY = ey - uy * Math.min(head * 0.8, arrowLen);
    const arrowHead = `${ex.toFixed(1)},${ey.toFixed(1)} ${(ex - ux * head - uy * hw).toFixed(1)},${(ey - uy * head + ux * hw).toFixed(1)} ${(ex - ux * head + uy * hw).toFixed(1)},${(ey - uy * head - ux * hw).toFixed(1)}`;
    const tanHalf = 56 * probePhase;
    const sq = 9;
    const sqPath = `M ${(probePx + ux * sq).toFixed(1)} ${(probePy + uy * sq).toFixed(1)} L ${(probePx + ux * sq + tx * sq).toFixed(1)} ${(probePy + uy * sq + ty * sq).toFixed(1)} L ${(probePx + tx * sq).toFixed(1)} ${(probePy + ty * sq).toFixed(1)}`;
    const badgeLeftPct = clamp(((ex + ux * 16) / SVG_W) * 100, 14, 72);
    const badgeTopPct = clamp(((ey + uy * 14) / SVG_H) * 100, 10, 78);
    return {
      ex,
      ey,
      shaftEndX,
      shaftEndY,
      arrowHead,
      tanX1: probePx - tx * tanHalf,
      tanY1: probePy - ty * tanHalf,
      tanX2: probePx + tx * tanHalf,
      tanY2: probePy + ty * tanHalf,
      sqPath,
      badgeLeftPct,
      badgeTopPct,
    };
  })();

  const heatmapLeftPct = `${(PAD_L / SVG_W) * 100}%`;
  const heatmapTopPct = `${(PAD_T / SVG_H) * 100}%`;
  const heatmapWidthPct = `${(plotW / SVG_W) * 100}%`;
  const heatmapHeightPct = `${(plotH / SVG_H) * 100}%`;

  const gradTex = probeEval
    ? `\\nabla f(${formatCompact(probeEval.x)},\\,${formatCompact(probeEval.y)}) = (${formatCompact(probeEval.grad.fx)},\\,${formatCompact(probeEval.grad.fy)})`
    : "";

  return (
    <div className={styles.stemPlot}>
      <div className={styles.controlBar}>
        <div className={styles.controlGroup}>
          <button
            type="button"
            className={styles.modeButton}
            data-active={playback.playing}
            onClick={() => (playback.playing ? playback.stop() : playback.play())}
          >
            {playback.playing ? "Dừng" : "Phát hoạt hình"}
          </button>
          <button
            type="button"
            className={styles.modeButton}
            data-active={viewMode === "2d"}
            onClick={() => setViewMode("2d")}
          >
            2D Đường đồng mức
          </button>
          <button
            type="button"
            className={styles.modeButton}
            data-active={viewMode === "3d"}
            onClick={() => setViewMode("3d")}
          >
            3D Mặt cong
          </button>
        </div>
        {viewMode === "3d" && (
          <button
            type="button"
            className={styles.visualActionBtn}
            onClick={() => {
              setAzimuth(0.68);
              setElevation(0.56);
            }}
          >
            Đặt lại góc nhìn
          </button>
        )}
      </div>

      <div className={styles.formulaBar} aria-live="polite">
        <VisualTex tex={`f(x,y) = ${exprToTex(visual.expr)}`} className={styles.formulaItem} />
        {viewMode === "2d" && probeEval ? (
          <>
            <span className={styles.formulaSep}>·</span>
            <VisualTex tex={gradTex} className={styles.formulaAccent} />
            <span className={styles.formulaHint}>
              (f = {formatCompact(probeEval.z)})
            </span>
          </>
        ) : (
          <span className={styles.formulaHint}>Kéo chuột để xoay mặt cong 3D</span>
        )}
      </div>

      <div className={styles.plotCanvasStack}>
        {viewMode === "2d" && (
          <canvas
            ref={canvasRef}
            width={220}
            height={160}
            className={styles.heatmapCanvas}
            style={{
              left: heatmapLeftPct,
              top: heatmapTopPct,
              width: heatmapWidthPct,
              height: heatmapHeightPct,
              opacity: heatmapPhase,
            }}
            aria-hidden="true"
          />
        )}

        <svg
          ref={svgRef}
          className={styles.stemSvg}
          data-interactive={viewMode === "2d" ? (draggingProbe ? "grabbing" : "grab") : "orbit"}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          role="img"
          aria-label={`${visual.title}: đường đồng mức ${visual.expr}`}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            if (viewMode === "3d") {
              dragging3d.current = { x: event.clientX, y: event.clientY, az: azimuth, el: elevation };
              return;
            }
            setDraggingProbe(true);
            updateProbeFromEvent(event);
          }}
          onPointerMove={(event) => {
            if (viewMode === "3d") {
              if (!dragging3d.current) return;
              const dx = event.clientX - dragging3d.current.x;
              const dy = event.clientY - dragging3d.current.y;
              setAzimuth(dragging3d.current.az + dx * 0.01);
              setElevation(clamp(dragging3d.current.el + dy * 0.008, 0.12, 1.35));
              return;
            }
            if (draggingProbe) {
              updateProbeFromEvent(event);
            }
          }}
          onPointerUp={(event) => {
            event.currentTarget.releasePointerCapture?.(event.pointerId);
            dragging3d.current = null;
            setDraggingProbe(false);
          }}
          onPointerCancel={() => {
            dragging3d.current = null;
            setDraggingProbe(false);
          }}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} rx={8} />
            </clipPath>
          </defs>

          <rect
            x={PAD_L}
            y={PAD_T}
            width={plotW}
            height={plotH}
            rx={8}
            className={viewMode === "2d" ? styles.plotFrameOnly : styles.plotBg}
          />

          {viewMode === "2d" ? (
            <>
              <g clipPath={`url(#${clipId})`} data-role="contour-2d">
                <g style={{ opacity: contourPhase }}>
                  {fieldData.isoSegments.map((seg, idx) => (
                    <line
                      key={`iso-${idx}`}
                      x1={mapX(seg.x1)}
                      y1={mapY(seg.y1)}
                      x2={mapX(seg.x2)}
                      y2={mapY(seg.y2)}
                      className={styles.contourLine}
                    />
                  ))}
                </g>

                {fieldPhase > 0.02 &&
                  fieldData.gradArrows.map((arrow, idx) => {
                    const px = mapX(arrow.x);
                    const py = mapY(arrow.y);
                    const scaleLen = clamp(9 + Math.log1p(arrow.mag) * 4.2, 10, 21) * fieldPhase;
                    const x2 = px + arrow.ux * scaleLen;
                    const y2 = py - arrow.uy * scaleLen;
                    const ux = arrow.ux;
                    const uy = -arrow.uy;
                    const head = 4.5;
                    const leftX = x2 - ux * head - uy * (head * 0.52);
                    const leftY = y2 - uy * head + ux * (head * 0.52);
                    const rightX = x2 - ux * head + uy * (head * 0.52);
                    const rightY = y2 - uy * head - ux * (head * 0.52);
                    return (
                      <g key={`ga-${idx}`} data-role="gradient-arrow" style={{ opacity: fieldPhase }}>
                        <line x1={px} y1={py} x2={x2} y2={y2} className={styles.gradientShaft} />
                        <polygon
                          points={`${x2.toFixed(1)},${y2.toFixed(1)} ${leftX.toFixed(1)},${leftY.toFixed(1)} ${rightX.toFixed(1)},${rightY.toFixed(1)}`}
                          className={styles.gradientHead}
                        />
                      </g>
                    );
                  })}

                {(visual.points ?? []).map((pt, idx) => {
                  const px = mapX(pt.x);
                  const py = mapY(pt.y);
                  return (
                    <g key={`cpt-${idx}`} data-role="contour-point">
                      <circle cx={px} cy={py} r={4.5} className={styles.pointDot} />
                      {pt.label && (
                        <text x={px + 9} y={py - 7} className={styles.pointLabel}>
                          {pt.label}
                        </text>
                      )}
                    </g>
                  );
                })}

                {probePhase > 0.02 && (
                  <g data-role="gradient-probe" style={{ opacity: probePhase }}>
                    {probeGeom && (
                      <>
                        <line
                          x1={probeGeom.tanX1}
                          y1={probeGeom.tanY1}
                          x2={probeGeom.tanX2}
                          y2={probeGeom.tanY2}
                          className={styles.probeTangent}
                        />
                        <path d={probeGeom.sqPath} className={styles.rightAngleMark} />
                        <line
                          x1={probePx}
                          y1={probePy}
                          x2={probeGeom.shaftEndX}
                          y2={probeGeom.shaftEndY}
                          className={styles.probeArrowShaft}
                        />
                        <polygon points={probeGeom.arrowHead} className={styles.probeArrowHead} />
                      </>
                    )}
                    <circle cx={probePx} cy={probePy} r={10} className={styles.probeHalo} />
                    <circle cx={probePx} cy={probePy} r={5} className={styles.probeCore} />
                  </g>
                )}
              </g>

              {xTicks.map((tick) => (
                <g key={`cxt-${tick}`}>
                  <line x1={mapX(tick)} y1={PAD_T + plotH} x2={mapX(tick)} y2={PAD_T + plotH + 4} className={styles.tickMark} />
                  <text x={mapX(tick)} y={PAD_T + plotH + 17} textAnchor="middle" className={styles.tickLabel}>
                    {formatCompact(tick)}
                  </text>
                </g>
              ))}
              {yTicks.map((tick) => (
                <g key={`cyt-${tick}`}>
                  <line x1={PAD_L - 4} y1={mapY(tick)} x2={PAD_L} y2={mapY(tick)} className={styles.tickMark} />
                  <text x={PAD_L - 8} y={mapY(tick) + 4} textAnchor="end" className={styles.tickLabel}>
                    {formatCompact(tick)}
                  </text>
                </g>
              ))}
              <text x={PAD_L + plotW} y={SVG_H - 8} textAnchor="end" className={styles.axisName}>
                {visual.xLabel}
              </text>
              <text x={PAD_L + 4} y={PAD_T - 6} textAnchor="start" className={styles.axisName}>
                {visual.yLabel}
              </text>
            </>
          ) : (
            <g data-role="surface-3d">
              {surface3d && (
                <g>
                  <line
                    x1={surface3d.axes3d.origin.sx}
                    y1={surface3d.axes3d.origin.sy}
                    x2={surface3d.axes3d.xEnd.sx}
                    y2={surface3d.axes3d.xEnd.sy}
                    className={styles.axisLine}
                  />
                  <line
                    x1={surface3d.axes3d.origin.sx}
                    y1={surface3d.axes3d.origin.sy}
                    x2={surface3d.axes3d.yEnd.sx}
                    y2={surface3d.axes3d.yEnd.sy}
                    className={styles.axisLine}
                  />
                  <line
                    x1={surface3d.axes3d.origin.sx}
                    y1={surface3d.axes3d.origin.sy}
                    x2={surface3d.axes3d.zEnd.sx}
                    y2={surface3d.axes3d.zEnd.sy}
                    className={styles.axisLine}
                  />
                  <text x={surface3d.axes3d.xEnd.sx + 6} y={surface3d.axes3d.xEnd.sy + 4} className={styles.axisName}>
                    {visual.xLabel}
                  </text>
                  <text x={surface3d.axes3d.yEnd.sx + 6} y={surface3d.axes3d.yEnd.sy + 4} className={styles.axisName}>
                    {visual.yLabel}
                  </text>
                  <text x={surface3d.axes3d.zEnd.sx + 6} y={surface3d.axes3d.zEnd.sy + 4} className={styles.axisName}>
                    z
                  </text>
                </g>
              )}
              {surface3d?.quads.map((q, idx) => (
                <polygon
                  key={`q-${idx}`}
                  points={q.points}
                  fill={q.fill}
                  fillOpacity={0.92}
                  stroke={stageMode === "cinema" ? "rgba(255, 255, 255, 0.14)" : "rgba(15, 23, 42, 0.18)"}
                  strokeWidth={0.55}
                />
              ))}
            </g>
          )}
        </svg>

        {viewMode === "2d" && probeGeom && probePhase > 0.7 && (
          <div
            className={styles.katexOverlay}
            style={{ left: `${probeGeom.badgeLeftPct}%`, top: `${probeGeom.badgeTopPct}%` }}
          >
            <VisualTex tex={`\\nabla f(P)`} />
          </div>
        )}
      </div>

      {visual.params && visual.params.length > 0 && (
        <div className={styles.sliderGroup}>
          {visual.params.map((param) => {
            const key = param.name.toLowerCase();
            const current = paramValues[key] ?? param.value;
            return (
              <label key={key} className={styles.sliderRow}>
                <span>
                  {param.label ?? param.name} = <strong>{formatCompact(current)}</strong>
                </span>
                <input
                  type="range"
                  min={param.min}
                  max={param.max}
                  step={param.step ?? (param.max - param.min) / 80}
                  value={current}
                  onChange={(event) => {
                    const nextVal = Number(event.target.value);
                    setParamValues((prev) => ({ ...prev, [key]: nextVal }));
                  }}
                />
              </label>
            );
          })}
        </div>
      )}

      <div className={styles.legend}>
        <span className={styles.legendItem} data-tone="primary">
          <span className={styles.legendLine} />
          <span>Kéo điểm P để xem tiếp tuyến đường mức & góc vuông</span>
        </span>
        <span className={styles.legendItem} data-tone="info">
          <span>
            Miền z ≈ [{formatCompact(fieldData.zMin)}; {formatCompact(fieldData.zMax)}]
          </span>
        </span>
      </div>
    </div>
  );
}

function realEigen2x2(a: number, b: number, c: number, d: number): Array<{ lambda: number; vx: number; vy: number }> {
  const trace = a + d;
  const det = a * d - b * c;
  const disc = trace * trace - 4 * det;
  if (disc < -1e-9) return [];
  const sqrtDisc = Math.sqrt(Math.max(0, disc));
  const lambdas = disc <= 1e-9 ? [trace * 0.5] : [(trace + sqrtDisc) * 0.5, (trace - sqrtDisc) * 0.5];
  const out: Array<{ lambda: number; vx: number; vy: number }> = [];
  for (const lam of lambdas) {
    let vx = 1;
    let vy = 0;
    if (Math.abs(b) > 1e-7 || Math.abs(a - lam) > 1e-7) {
      if (Math.abs(b) >= Math.abs(c)) {
        vx = b;
        vy = lam - a;
      } else {
        vx = lam - d;
        vy = c;
      }
      const norm = Math.hypot(vx, vy);
      if (norm > 1e-9) {
        vx /= norm;
        vy /= norm;
      } else {
        vx = 1;
        vy = 0;
      }
    }
    out.push({ lambda: lam, vx, vy });
  }
  return out;
}

export function Transform2DDiagram({
  visual,
  svgRef,
  stageMode = "cinema",
}: {
  visual: Transform2DVisual;
  svgRef?: RefObject<SVGSVGElement | null>;
  stageMode?: StageMode;
}) {
  const [t, setT] = useState(1);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return;
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setT(1);
      setPlaying(false);
      return;
    }
    const startedAt = performance.now();
    const duration = 2000;
    let frame = 0;
    const step = (now: number) => {
      const progress = clamp((now - startedAt) / duration, 0, 1);
      setT(manimSmooth(progress));
      if (progress < 1) {
        frame = requestAnimationFrame(step);
      } else {
        setPlaying(false);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const [[a, b], [c, d]] = visual.matrix;
  const det = a * d - b * c;
  const eigen = useMemo(
    () => (visual.showEigen ? realEigen2x2(a, b, c, d) : []),
    [a, b, c, d, visual.showEigen],
  );

  // Interpolated matrix M(t) = (1 - t) I + t A
  const ma = 1 + t * (a - 1);
  const mb = t * b;
  const mc = t * c;
  const md = 1 + t * (d - 1);

  const tx = (x: number, y: number): [number, number] => [ma * x + mb * y, mc * x + md * y];

  const SVG_W = 560;
  const SVG_H = 330;
  const corners = [
    tx(0, 0),
    tx(1, 0),
    tx(0, 1),
    tx(1, 1),
    ...(visual.vectors ?? []).flatMap((v) => [[v.dx, v.dy] as [number, number], tx(v.dx, v.dy)]),
  ];
  const maxAbsX = Math.max(2.6, ...corners.map((p) => Math.abs(p[0]) + 0.6));
  const maxAbsY = Math.max(2.6, ...corners.map((p) => Math.abs(p[1]) + 0.6));
  const scale = Math.min((SVG_W - 72) / (2 * maxAbsX), (SVG_H - 56) / (2 * maxAbsY));
  const cx = SVG_W * 0.5;
  const cy = SVG_H * 0.5;
  const mapX = (x: number) => cx + x * scale;
  const mapY = (y: number) => cy - y * scale;

  const gridRange = [-3, -2, -1, 0, 1, 2, 3];
  const p00 = tx(0, 0);
  const p10 = tx(1, 0);
  const p11 = tx(1, 1);
  const p01 = tx(0, 1);

  const drawArrow = (x: number, y: number, label: string, tone: VisualTone, key: string) => {
    const x2 = mapX(x);
    const y2 = mapY(y);
    const len = Math.hypot(x2 - cx, y2 - cy);
    if (len < 2) return null;
    const ux = (x2 - cx) / len;
    const uy = (y2 - cy) / len;
    const head = Math.min(12, Math.max(7, len * 0.25));
    const hw = head * 0.44;
    const bx = x2 - ux * head;
    const by = y2 - uy * head;
    return (
      <g key={key} className={styles.vectorGroup} data-tone={tone} data-role="transform-vector">
        <line x1={cx} y1={cy} x2={x2 - ux * head * 0.8} y2={y2 - uy * head * 0.8} className={styles.vectorShaft} />
        <polygon
          points={`${x2.toFixed(1)},${y2.toFixed(1)} ${(bx - uy * hw).toFixed(1)},${(by + ux * hw).toFixed(1)} ${(bx + uy * hw).toFixed(1)},${(by - ux * hw).toFixed(1)}`}
          className={styles.vectorHead}
        />
        <text
          x={clamp(x2 + ux * 13, 24, SVG_W - 24)}
          y={clamp(y2 + uy * 13 + 4, 22, SVG_H - 14)}
          textAnchor="middle"
          className={styles.vectorLabel}
        >
          {label}
        </text>
      </g>
    );
  };

  const matrixTex = `A = \\begin{bmatrix}${formatCompact(a)} & ${formatCompact(b)}\\\\ ${formatCompact(c)} & ${formatCompact(d)}\\end{bmatrix}`;

  return (
    <div className={styles.stemPlot} data-stage={stageMode}>
      <div className={styles.formulaBar} aria-live="polite">
        <span className={styles.readoutCoord}>det(A) = {formatCompact(det)}</span>
        <span className={styles.formulaSep}>·</span>
        <VisualTex tex={matrixTex} className={styles.formulaItem} />
        {eigen.length > 0 && (
          <>
            <span className={styles.formulaSep}>·</span>
            <VisualTex
              tex={eigen.map((e, i) => `\\lambda_${i + 1}=${formatCompact(e.lambda)}`).join(",\\;")}
              className={styles.formulaAccent}
            />
          </>
        )}
      </div>

      <svg
        ref={svgRef}
        className={styles.stemSvg}
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        role="img"
        aria-label={`${visual.title}: biến đổi tuyến tính det(A) = ${formatCompact(det)}`}
      >
        <rect x={8} y={8} width={SVG_W - 16} height={SVG_H - 16} rx={10} className={styles.plotBg} />

        {gridRange.map((k) => (
          <g key={`bg-${k}`}>
            <line x1={mapX(k)} y1={16} x2={mapX(k)} y2={SVG_H - 16} className={styles.gridLine} />
            <line x1={16} y1={mapY(k)} x2={SVG_W - 16} y2={mapY(k)} className={styles.gridLine} />
          </g>
        ))}

        {gridRange.map((k) => {
          const v1 = tx(k, -3);
          const v2 = tx(k, 3);
          const h1 = tx(-3, k);
          const h2 = tx(3, k);
          return (
            <g key={`tg-${k}`} data-role="transformed-grid">
              <line x1={mapX(v1[0])} y1={mapY(v1[1])} x2={mapX(v2[0])} y2={mapY(v2[1])} className={styles.transformedGridLine} />
              <line x1={mapX(h1[0])} y1={mapY(h1[1])} x2={mapX(h2[0])} y2={mapY(h2[1])} className={styles.transformedGridLine} />
            </g>
          );
        })}

        <polygon
          points={`${mapX(p00[0])},${mapY(p00[1])} ${mapX(p10[0])},${mapY(p10[1])} ${mapX(p11[0])},${mapY(p11[1])} ${mapX(p01[0])},${mapY(p01[1])}`}
          className={styles.shadeArea}
          data-tone={det >= 0 ? "primary" : "warn"}
        />

        {eigen.map((eig, idx) => (
          <line
            key={`eig-${idx}`}
            x1={mapX(-eig.vx * 4)}
            y1={mapY(-eig.vy * 4)}
            x2={mapX(eig.vx * 4)}
            y2={mapY(eig.vy * 4)}
            className={styles.eigenLine}
          />
        ))}

        <line x1={16} y1={cy} x2={SVG_W - 16} y2={cy} className={styles.axisLine} />
        <line x1={cx} y1={16} x2={cx} y2={SVG_H - 16} className={styles.axisLine} />

        {drawArrow(p10[0], p10[1], "e1'", "primary", "e1")}
        {drawArrow(p01[0], p01[1], "e2'", "info", "e2")}
        {(visual.vectors ?? []).map((v, idx) => {
          const tv = tx(v.dx, v.dy);
          return drawArrow(tv[0], tv[1], v.label, v.tone ?? DEFAULT_VECTOR_TONES[(idx + 2) % DEFAULT_VECTOR_TONES.length], `tv-${idx}`);
        })}

        <circle cx={cx} cy={cy} r={3.5} className={styles.originDot} />
      </svg>

      <div className={styles.sliderGroup}>
        <div className={styles.sliderRow}>
          <span>
            Nội suy biến đổi t = <strong>{formatCompact(t)}</strong>
          </span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={t}
            onChange={(event) => {
              setPlaying(false);
              setT(Number(event.target.value));
            }}
          />
          <button
            type="button"
            className={styles.visualActionBtn}
            onClick={() => {
              if (playing) {
                setPlaying(false);
              } else {
                setT(0);
                setPlaying(true);
              }
            }}
          >
            {playing ? "Tạm dừng" : "Phát hoạt hình"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ParametricPlot({
  visual,
  svgRef,
  stageMode = "cinema",
}: {
  visual: ParametricVisual;
  svgRef?: RefObject<SVGSVGElement | null>;
  stageMode?: StageMode;
}) {
  const [paramValues, setParamValues] = useState<Record<string, number>>(() =>
    buildInitialParamState(visual.params),
  );
  const [tMin, tMax] = visual.tDomain;
  const [currentT, setCurrentT] = useState(tMax);
  const [playing, setPlaying] = useState(false);

  const paramNames = useMemo(() => visual.params?.map((p) => p.name) ?? [], [visual.params]);
  const xFn = useMemo(() => compileParametricExpr(visual.xExpr, paramNames), [visual.xExpr, paramNames]);
  const yFn = useMemo(() => compileParametricExpr(visual.yExpr, paramNames), [visual.yExpr, paramNames]);

  useEffect(() => {
    if (!playing) return;
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setCurrentT(tMax);
      setPlaying(false);
      return;
    }
    const startedAt = performance.now();
    const duration = 2600;
    let frame = 0;
    const tick = (now: number) => {
      const frac = clamp((now - startedAt) / duration, 0, 1);
      setCurrentT(tMin + manimSmooth(frac) * (tMax - tMin));
      if (frac < 1) {
        frame = requestAnimationFrame(tick);
      } else {
        setPlaying(false);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, tMin, tMax]);

  const sampled = useMemo(() => {
    if (!xFn || !yFn) return null;
    const steps = 180;
    const pts: Array<{ t: number; x: number; y: number }> = [];
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let i = 0; i <= steps; i += 1) {
      const t = i === steps ? tMax : tMin + (i / steps) * (tMax - tMin);
      const x = xFn(t, paramValues);
      const y = yFn(t, paramValues);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        pts.push({ t, x, y });
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    if (pts.length < 2) return null;
    const spanX = Math.max(maxX - minX, 1);
    const spanY = Math.max(maxY - minY, 1);
    return {
      pts,
      xDomain: [minX - spanX * 0.1, maxX + spanX * 0.1] as [number, number],
      yDomain: [minY - spanY * 0.12, maxY + spanY * 0.12] as [number, number],
    };
  }, [xFn, yFn, tMin, tMax, paramValues]);

  if (!sampled || !xFn || !yFn) return null;

  const SVG_W = 580;
  const SVG_H = 330;
  const PAD_L = 54;
  const PAD_R = 22;
  const PAD_T = 20;
  const PAD_B = 40;
  const plotW = SVG_W - PAD_L - PAD_R;
  const plotH = SVG_H - PAD_T - PAD_B;
  const [xMin, xMax] = sampled.xDomain;
  const [yMin, yMax] = sampled.yDomain;
  const mapX = (x: number) => PAD_L + ((x - xMin) / (xMax - xMin)) * plotW;
  const mapY = (y: number) => PAD_T + ((yMax - y) / (yMax - yMin)) * plotH;

  const curX = xFn(currentT, paramValues);
  const curY = yFn(currentT, paramValues);
  const vx = numericDerivative((tt) => xFn(tt, paramValues), currentT);
  const vy = numericDerivative((tt) => yFn(tt, paramValues), currentT);
  const speed = Math.hypot(vx, vy);
  const trailPts = sampled.pts.filter((p) => p.t <= currentT + 1e-9);
  const xTicks = niceTicks(xMin, xMax, 6);
  const yTicks = niceTicks(yMin, yMax, 5);

  const px = mapX(curX);
  const py = mapY(curY);
  const velArrow = (() => {
    if (!visual.showVelocity || !Number.isFinite(speed) || speed <= 1e-6) return null;
    const ux = vx / speed;
    const uy = -vy / speed;
    const len = 38;
    const ex = px + ux * len;
    const ey = py + uy * len;
    const head = 7.5;
    const leftX = ex - ux * head - uy * (head * 0.45);
    const leftY = ey - uy * head + ux * (head * 0.45);
    const rightX = ex - ux * head + uy * (head * 0.45);
    const rightY = ey - uy * head - ux * (head * 0.45);
    return { ex, ey, pts: `${ex.toFixed(1)},${ey.toFixed(1)} ${leftX.toFixed(1)},${leftY.toFixed(1)} ${rightX.toFixed(1)},${rightY.toFixed(1)}` };
  })();

  return (
    <div className={styles.stemPlot} data-stage={stageMode}>
      <div className={styles.formulaBar} aria-live="polite">
        <VisualTex tex={`x(t)=${exprToTex(visual.xExpr)},\\; y(t)=${exprToTex(visual.yExpr)}`} className={styles.formulaItem} />
        <span className={styles.formulaSep}>·</span>
        <span className={styles.readoutCoord}>t = {formatCompact(currentT)}</span>
        {Number.isFinite(speed) && (
          <VisualTex tex={`\\|\\vec{v}\\|=${formatCompact(speed)}`} className={styles.formulaAccent} />
        )}
      </div>

      <svg
        ref={svgRef}
        className={styles.stemSvg}
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        role="img"
        aria-label={`${visual.title}: quỹ đạo x(t)=${visual.xExpr}, y(t)=${visual.yExpr}`}
      >
        <rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} rx={10} className={styles.plotBg} />
        {xTicks.map((tick) => (
          <g key={`pxt-${tick}`}>
            <line x1={mapX(tick)} y1={PAD_T} x2={mapX(tick)} y2={PAD_T + plotH} className={styles.gridLine} />
            <text x={mapX(tick)} y={PAD_T + plotH + 17} textAnchor="middle" className={styles.tickLabel}>
              {formatCompact(tick)}
            </text>
          </g>
        ))}
        {yTicks.map((tick) => (
          <g key={`pyt-${tick}`}>
            <line x1={PAD_L} y1={mapY(tick)} x2={PAD_L + plotW} y2={mapY(tick)} className={styles.gridLine} />
            <text x={PAD_L - 8} y={mapY(tick) + 4} textAnchor="end" className={styles.tickLabel}>
              {formatCompact(tick)}
            </text>
          </g>
        ))}
        {yMin <= 0 && yMax >= 0 && <line x1={PAD_L} y1={mapY(0)} x2={PAD_L + plotW} y2={mapY(0)} className={styles.axisLine} />}
        {xMin <= 0 && xMax >= 0 && <line x1={mapX(0)} y1={PAD_T} x2={mapX(0)} y2={PAD_T + plotH} className={styles.axisLine} />}

        <polyline
          points={sampled.pts.map((p) => `${mapX(p.x).toFixed(1)},${mapY(p.y).toFixed(1)}`).join(" ")}
          className={styles.curveGhost}
        />
        {trailPts.length >= 2 && (
          <>
            <polyline
              points={trailPts.map((p) => `${mapX(p.x).toFixed(1)},${mapY(p.y).toFixed(1)}`).join(" ")}
              className={styles.curveGlow}
              data-tone="primary"
            />
            <polyline
              points={trailPts.map((p) => `${mapX(p.x).toFixed(1)},${mapY(p.y).toFixed(1)}`).join(" ")}
              className={styles.curveLine}
              data-tone="primary"
            />
          </>
        )}

        {velArrow && Number.isFinite(px) && Number.isFinite(py) && (
          <g className={styles.vectorGroup} data-tone="warn" data-role="velocity-vector">
            <line x1={px} y1={py} x2={velArrow.ex} y2={velArrow.ey} className={styles.vectorShaft} />
            <polygon points={velArrow.pts} className={styles.vectorHead} />
          </g>
        )}

        {Number.isFinite(px) && Number.isFinite(py) && (
          <g>
            <circle cx={px} cy={py} r={10} className={styles.probeHalo} />
            <circle cx={px} cy={py} r={5.5} className={styles.particleDot} data-role="parametric-particle" />
          </g>
        )}

        <text x={PAD_L + plotW} y={SVG_H - 6} textAnchor="end" className={styles.axisName}>
          {visual.xLabel}
        </text>
        <text x={PAD_L + 4} y={PAD_T - 6} textAnchor="start" className={styles.axisName}>
          {visual.yLabel}
        </text>
      </svg>

      <div className={styles.sliderGroup}>
        <div className={styles.sliderRow}>
          <span>
            t = <strong>{formatCompact(currentT)}</strong>
          </span>
          <input
            type="range"
            min={tMin}
            max={tMax}
            step={(tMax - tMin) / 120}
            value={currentT}
            onChange={(event) => {
              setPlaying(false);
              setCurrentT(Number(event.target.value));
            }}
          />
          <button
            type="button"
            className={styles.visualActionBtn}
            onClick={() => {
              if (playing) {
                setPlaying(false);
              } else {
                setCurrentT(tMin);
                setPlaying(true);
              }
            }}
          >
            {playing ? "Tạm dừng" : "Phát hoạt hình"}
          </button>
        </div>

        {(visual.params ?? []).map((param) => {
          const key = param.name.toLowerCase();
          const current = paramValues[key] ?? param.value;
          return (
            <label key={key} className={styles.sliderRow}>
              <span>
                {param.label ?? param.name} = <strong>{formatCompact(current)}</strong>
              </span>
              <input
                type="range"
                min={param.min}
                max={param.max}
                step={param.step ?? (param.max - param.min) / 80}
                value={current}
                onChange={(event) => {
                  const nextVal = Number(event.target.value);
                  setParamValues((prev) => ({ ...prev, [key]: nextVal }));
                }}
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}
