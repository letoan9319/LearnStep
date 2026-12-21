"use client";

import { useId, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import {
  compileParameterizedExpr,
  hasTrigFunction,
  niceTicks,
  numericDerivative,
  piTicks,
  sampleFunctionPlot,
  type MathFn,
} from "@/core/math-eval";
import {
  CONTOUR_PLOT_RECT,
  ContourPlot,
  ParametricPlot,
  parseContourVisual,
  parseParametricVisual,
  parseTransform2DVisual,
  Transform2DDiagram,
  type ContourVisual,
  type ParametricVisual,
  type Transform2DVisual,
} from "./chat-visual-advanced";
import {
  exprToTex,
  phaseProgress,
  useManimPlayback,
  VisualTex,
  type StageMode,
} from "./visual-katex";
import {
  buildInitialParamState,
  clamp,
  cleanExprText,
  cleanShortText,
  DEFAULT_PLOT_TONES,
  DEFAULT_VECTOR_TONES,
  formatCompact,
  normalizeTone,
  parseDomain,
  parseVisualParams,
  readFiniteNum,
  shortText,
  type VisualParamSpec,
  type VisualTone,
} from "./chat-visual-shared";
import styles from "./chat-visual.module.css";

export type { VisualTone, VisualParamSpec, ContourVisual, Transform2DVisual, ParametricVisual };

type Bar = { label: string; value: number };
type Point = { x: number; y: number };
type Line = { type: "line"; title: string; xLabel: string; yLabel: string; points: Point[] };

type ConceptItem = { label: string; detail: string };
type Concept = { type: "concept"; title: string; center: string; items: ConceptItem[] };

export type PlotFunctionSpec = {
  expr: string;
  label?: string;
  tone?: VisualTone;
};

export type PlotShadeSpec = {
  from: number;
  to: number;
  fnIndex?: number;
};

export type PlotMarkerSpec = {
  x: number;
  y?: number;
  label?: string;
};

export type PlotVisual = {
  type: "plot";
  title: string;
  xDomain: [number, number];
  yDomain?: [number, number];
  xLabel: string;
  yLabel: string;
  functions: PlotFunctionSpec[];
  shade?: PlotShadeSpec;
  tangentAt?: number;
  points?: PlotMarkerSpec[];
  params?: VisualParamSpec[];
};

export type VectorItem = {
  label: string;
  x: number;
  y: number;
  dx: number;
  dy: number;
  tone?: VisualTone;
};

export type VectorVisual = {
  type: "vector";
  title: string;
  grid: boolean;
  planeAngle?: number;
  bodyLabel?: string;
  vectors: VectorItem[];
};

export type Visual =
  | { type: "flow"; title: string; steps: string[] }
  | { type: "bar"; title: string; items: Bar[] }
  | Line
  | Concept
  | PlotVisual
  | VectorVisual
  | ContourVisual
  | Transform2DVisual
  | ParametricVisual;

function parseJsonLenient(cleaned: string): unknown {
  const tryParse = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      const escaped = text
        .replace(/\\(?!(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))/g, "\\\\")
        .replace(/\r?\n/g, " ");
      try {
        return JSON.parse(escaped);
      } catch {
        return null;
      }
    }
  };
  const first = tryParse(cleaned);
  if (first !== null) return first;
  if (/[“”]/.test(cleaned)) {
    return tryParse(cleaned.replace(/[“”]/g, '"'));
  }
  return null;
}

const finiteNum = (value: unknown, limit = 1e6): value is number =>
  readFiniteNum(value, limit) !== undefined;

function bar(value: unknown): value is Bar {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<Bar>;
  return shortText(item.label) && typeof item.value === "number" && Number.isFinite(item.value);
}

function conceptItem(value: unknown): value is ConceptItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ConceptItem>;
  return shortText(item.label) && shortText(item.detail);
}

function point(value: unknown): value is Point {
  if (!value || typeof value !== "object") return false;
  const { x, y } = value as Partial<Point>;
  return typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 1e100 &&
    typeof y === "number" && Number.isFinite(y) && Math.abs(y) <= 1e100;
}

function parsePlotVisual(candidate: Record<string, unknown>, title: string): PlotVisual | null {
  const rawXDomain = candidate.xDomain ?? candidate.xRange ?? candidate.domain;
  let xDomain: [number, number] = [-5, 5];
  if (rawXDomain !== undefined && rawXDomain !== null) {
    const parsed = parseDomain(rawXDomain);
    if (!parsed) return null;
    xDomain = parsed;
  }

  const rawYDomain = candidate.yDomain ?? candidate.yRange;
  let yDomain: [number, number] | undefined;
  if (rawYDomain !== undefined && rawYDomain !== null) {
    const parsed = parseDomain(rawYDomain);
    if (!parsed) return null;
    yDomain = parsed;
  }

  const xLabel = cleanShortText(candidate.xLabel) ?? "x";
  const yLabel = cleanShortText(candidate.yLabel) ?? "y";

  let rawFunctions: unknown[] | null = null;
  if (Array.isArray(candidate.functions)) {
    rawFunctions = candidate.functions;
  } else if (Array.isArray(candidate.curves)) {
    rawFunctions = candidate.curves;
  } else if (shortText(candidate.expr ?? candidate.fn ?? candidate.formula)) {
    rawFunctions = [{ expr: candidate.expr ?? candidate.fn ?? candidate.formula, label: candidate.label }];
  }
  if (!rawFunctions || rawFunctions.length < 1 || rawFunctions.length > 5) return null;

  const params = parseVisualParams(candidate.params);
  const paramNames = params?.map((p) => p.name) ?? [];

  const functions: PlotFunctionSpec[] = [];
  for (const entry of rawFunctions) {
    if (typeof entry === "string") {
      const expr = cleanExprText(entry);
      if (!expr || !compileParameterizedExpr(expr, paramNames)) return null;
      functions.push({ expr });
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const item = entry as Record<string, unknown>;
    const rawExpr = item.expr ?? item.fn ?? item.formula;
    if (typeof rawExpr !== "string") return null;
    const expr = cleanExprText(rawExpr);
    if (!expr || !compileParameterizedExpr(expr, paramNames)) return null;
    const label = cleanShortText(item.label);
    const tone = normalizeTone(item.tone);
    functions.push({ expr, label, tone });
  }

  let shade: PlotShadeSpec | undefined;
  if (candidate.shade !== undefined && candidate.shade !== null && typeof candidate.shade === "object" && !Array.isArray(candidate.shade)) {
    const rawShade = candidate.shade as Record<string, unknown>;
    const rawFrom = readFiniteNum(rawShade.from);
    const rawTo = readFiniteNum(rawShade.to);
    if (rawFrom !== undefined && rawTo !== undefined && rawFrom !== rawTo) {
      let fnIndex = 0;
      if (
        typeof rawShade.fnIndex === "number" &&
        Number.isInteger(rawShade.fnIndex) &&
        rawShade.fnIndex >= 0 &&
        rawShade.fnIndex < functions.length
      ) {
        fnIndex = rawShade.fnIndex;
      }
      shade = {
        from: Math.min(rawFrom, rawTo),
        to: Math.max(rawFrom, rawTo),
        fnIndex,
      };
    }
  }

  let tangentAt: number | undefined;
  if (candidate.tangentAt !== undefined && candidate.tangentAt !== null) {
    tangentAt = readFiniteNum(candidate.tangentAt);
  }

  let points: PlotMarkerSpec[] | undefined;
  if (Array.isArray(candidate.points)) {
    const parsedPoints: PlotMarkerSpec[] = [];
    for (const entry of candidate.points.slice(0, 12)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      const xVal = readFiniteNum(item.x);
      if (xVal === undefined) continue;
      const yVal = item.y !== undefined && item.y !== null ? readFiniteNum(item.y) : undefined;
      const label = cleanShortText(item.label);
      parsedPoints.push({
        x: xVal,
        y: yVal,
        label,
      });
    }
    if (parsedPoints.length > 0) points = parsedPoints;
  }

  return {
    type: "plot",
    title,
    xDomain,
    yDomain,
    xLabel,
    yLabel,
    functions,
    shade,
    tangentAt,
    points,
    params,
  };
}

function parseVectorVisual(candidate: Record<string, unknown>, title: string): VectorVisual | null {
  if (!Array.isArray(candidate.vectors)) return null;
  const rawVectors = candidate.vectors;
  if (rawVectors.length < 1 || rawVectors.length > 8) return null;

  let planeAngle: number | undefined;
  if (candidate.planeAngle !== undefined && candidate.planeAngle !== null) {
    if (
      typeof candidate.planeAngle !== "number" ||
      !Number.isFinite(candidate.planeAngle) ||
      candidate.planeAngle < -60 ||
      candidate.planeAngle > 60
    ) {
      return null;
    }
    planeAngle = candidate.planeAngle;
  }

  let bodyLabel: string | undefined;
  if (candidate.bodyLabel !== undefined && candidate.bodyLabel !== null) {
    const cleanedBody = cleanShortText(candidate.bodyLabel);
    if (!cleanedBody) return null;
    bodyLabel = cleanedBody;
  }

  let grid: boolean;
  if (candidate.grid !== undefined && candidate.grid !== null) {
    if (typeof candidate.grid !== "boolean") return null;
    grid = candidate.grid;
  } else {
    grid = bodyLabel === undefined && planeAngle === undefined;
  }

  const vectors: VectorItem[] = [];
  let hasNonZero = false;
  for (const entry of rawVectors) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const item = entry as Record<string, unknown>;
    const cleanedLabel = cleanShortText(item.label ?? item.name);
    if (!cleanedLabel) return null;
    const dx = readFiniteNum(item.dx);
    const dy = readFiniteNum(item.dy);
    if (dx === undefined || dy === undefined) return null;
    const x = item.x === undefined || item.x === null ? 0 : readFiniteNum(item.x);
    const y = item.y === undefined || item.y === null ? 0 : readFiniteNum(item.y);
    if (x === undefined || y === undefined) return null;
    if (Math.hypot(dx, dy) > 1e-9) hasNonZero = true;
    vectors.push({
      label: cleanedLabel,
      x,
      y,
      dx,
      dy,
      tone: normalizeTone(item.tone),
    });
  }

  if (!hasNonZero) return null;

  return {
    type: "vector",
    title,
    grid,
    planeAngle,
    bodyLabel,
    vectors,
  };
}

export function parseChatVisual(source: string): Visual | null {
  if (source.length > 6000) return null;
  const cleaned = source.trim().replace(/,\s*([}\]])/g, "$1");
  if (!cleaned) return null;
  const candidate = parseJsonLenient(cleaned);
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const record = candidate as Record<string, unknown>;
  const title = cleanShortText(record.title);
  if (!title) return null;

  if (record.type === "plot") {
    return parsePlotVisual(record, title);
  }
  if (record.type === "vector") {
    return parseVectorVisual(record, title);
  }
  if (record.type === "contour") {
    return parseContourVisual(record, title);
  }
  if (record.type === "transform2d") {
    return parseTransform2DVisual(record, title);
  }
  if (record.type === "parametric") {
    return parseParametricVisual(record, title);
  }
  if (record.type === "flow" && Array.isArray(record.steps) &&
    record.steps.length >= 2 && record.steps.length <= 8 && record.steps.every(shortText)) {
    return { type: "flow", title, steps: record.steps };
  }
  if (record.type === "bar" && Array.isArray(record.items) &&
    record.items.length >= 1 && record.items.length <= 8 && record.items.every(bar)) {
    return { type: "bar", title, items: record.items };
  }
  if (record.type === "concept" && shortText(record.center) && Array.isArray(record.items) &&
    record.items.length >= 1 && record.items.length <= 6 && record.items.every(conceptItem)) {
    return { type: "concept", title, center: record.center, items: record.items };
  }
  if (record.type === "line" && shortText(record.xLabel) && shortText(record.yLabel) &&
    Array.isArray(record.points)) {
    const rawPoints: unknown[] = record.points;
    if (rawPoints.length < 2 || rawPoints.length > 8 || !rawPoints.every(point) ||
      new Set(rawPoints.map((p) => p.x)).size !== rawPoints.length) return null;
    const points = [...rawPoints].sort((a, b) => a.x - b.x);
    return { type: "line", title, xLabel: record.xLabel, yLabel: record.yLabel, points };
  }
  return null;
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("vi-VN", {
    maximumSignificantDigits: 8,
    notation: Math.abs(value) >= 1e9 || (value !== 0 && Math.abs(value) < 1e-6)
      ? "scientific" : "standard",
  }).format(value);
}

function resolveSvgCustomProps(source: SVGSVGElement, clone: SVGSVGElement, themeEl?: HTMLElement | null): string {
  const computed = typeof window !== "undefined" ? window.getComputedStyle(themeEl ?? source) : null;
  const serialized = new XMLSerializer().serializeToString(clone);
  if (!computed) return serialized;
  const varNames = [
    "--surface",
    "--surface-alt",
    "--line",
    "--line-strong",
    "--control-line",
    "--text",
    "--muted",
    "--primary-edge",
    "--secondary-edge",
    "--info-ink",
    "--yellow-accent",
    "--font-mono",
    "--font-body",
    "--stage-bg",
    "--stage-plot-bg",
    "--stage-grid",
    "--stage-axis",
    "--stage-ink",
    "--stage-muted",
    "--stage-primary",
    "--stage-secondary",
    "--stage-info",
    "--stage-warn",
    "--stage-neutral",
    "--stage-probe",
    "--stage-contour",
    "--stage-grad",
  ];
  const defs: string[] = [];
  for (const name of varNames) {
    const val = computed.getPropertyValue(name).trim();
    if (val) defs.push(`${name}:${val};`);
  }
  const styleBlock = defs.length
    ? `<style>svg{${defs.join("")}}</style>`
    : "";
  return serialized.replace(/<svg\b([^>]*)>/, `<svg$1>${styleBlock}`);
}

function downloadSvgVisual(
  svg: SVGSVGElement | null,
  title: string,
  asPng: boolean,
  themeEl?: HTMLElement | null,
  backdropCanvas?: HTMLCanvasElement | null,
) {
  if (!svg || typeof window === "undefined") return;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  if (!clone.getAttribute("xmlns")) {
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }
  const raw = resolveSvgCustomProps(svg, clone, themeEl);
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "learnstep-visual";

  if (!asPng) {
    const blob = new Blob([raw], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${slug}.svg`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }

  const viewBox = svg.viewBox?.baseVal;
  const width = viewBox && viewBox.width > 0 ? viewBox.width * 2 : 1160;
  const height = viewBox && viewBox.height > 0 ? viewBox.height * 2 : 696;
  const stageBg = typeof window !== "undefined"
    ? window.getComputedStyle(themeEl ?? svg).getPropertyValue("--stage-bg").trim()
    : "";
  const svgBlob = new Blob([raw], { type: "image/svg+xml;charset=utf-8" });
  const svgUrl = URL.createObjectURL(svgBlob);
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      if (stageBg) {
        ctx.fillStyle = stageBg;
        ctx.fillRect(0, 0, width, height);
      }
      if (backdropCanvas && backdropCanvas.width > 0 && backdropCanvas.height > 0) {
        const sx = width / CONTOUR_PLOT_RECT.svgW;
        const sy = height / CONTOUR_PLOT_RECT.svgH;
        ctx.drawImage(
          backdropCanvas,
          CONTOUR_PLOT_RECT.padL * sx,
          CONTOUR_PLOT_RECT.padT * sy,
          CONTOUR_PLOT_RECT.plotW * sx,
          CONTOUR_PLOT_RECT.plotH * sy,
        );
      }
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) return;
        const pngUrl = URL.createObjectURL(pngBlob);
        const link = document.createElement("a");
        link.href = pngUrl;
        link.download = `${slug}.png`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(pngUrl), 1000);
      }, "image/png");
    }
    URL.revokeObjectURL(svgUrl);
  };
  img.onerror = () => URL.revokeObjectURL(svgUrl);
  img.src = svgUrl;
}

function FunctionPlot({
  visual,
  svgRef,
  stageMode = "cinema",
}: {
  visual: PlotVisual;
  svgRef?: RefObject<SVGSVGElement | null>;
  stageMode?: StageMode;
}) {
  const clipId = useId();
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [paramValues, setParamValues] = useState<Record<string, number>>(() =>
    buildInitialParamState(visual.params),
  );
  const [domainOverride, setDomainOverride] = useState<[number, number] | null>(null);
  const [hiddenCurves, setHiddenCurves] = useState<Record<number, boolean>>({});
  const [tangentEnabled, setTangentEnabled] = useState(visual.tangentAt !== undefined);
  const [tangentXOverride, setTangentXOverride] = useState<number | null>(null);
  const draggingTangent = useRef(false);
  const playback = useManimPlayback(2200);

  const activeXDomain = domainOverride ?? visual.xDomain;
  const activeTangentX = tangentEnabled
    ? (tangentXOverride ?? visual.tangentAt ?? (activeXDomain[0] + activeXDomain[1]) * 0.5)
    : undefined;
  const paramNames = useMemo(() => visual.params?.map((p) => p.name) ?? [], [visual.params]);

  const computed = useMemo(() => {
    const compiled = visual.functions
      .map((spec, idx) => {
        const paramFn = compileParameterizedExpr(spec.expr, paramNames);
        if (!paramFn) return null;
        const fn: MathFn = (x: number) => paramFn(x, paramValues);
        return {
          fn,
          expr: spec.expr,
          label: spec.label ?? `f${visual.functions.length > 1 ? idx + 1 : ""}(x) = ${spec.expr}`,
          tone: spec.tone ?? DEFAULT_PLOT_TONES[idx % DEFAULT_PLOT_TONES.length],
          hasTrig: hasTrigFunction(spec.expr),
        };
      })
      .filter(
        (item): item is { fn: MathFn; expr: string; label: string; tone: VisualTone; hasTrig: boolean } =>
          item !== null,
      );

    const visibleIndices = compiled
      .map((_, idx) => idx)
      .filter((idx) => !hiddenCurves[idx]);
    const activeIndices = visibleIndices.length > 0 ? visibleIndices : compiled.map((_, idx) => idx);
    const activeFns = activeIndices.map((idx) => compiled[idx].fn);
    const sample = sampleFunctionPlot(activeFns.length ? activeFns : compiled.map((c) => c.fn), activeXDomain, visual.yDomain, 240);

    const fns = compiled.map((c) => c.fn);
    const resolvedPoints = (visual.points ?? [])
      .map((pt) => {
        const y = pt.y !== undefined ? pt.y : fns[0](pt.x);
        return Number.isFinite(y) ? { x: pt.x, y, label: pt.label } : null;
      })
      .filter((pt): pt is { x: number; y: number; label: string | undefined } => pt !== null);

    let tangent: { x0: number; y0: number; slope: number; x1: number; y1: number; x2: number; y2: number } | null = null;
    if (activeTangentX !== undefined && fns.length > 0) {
      const x0 = activeTangentX;
      const y0 = fns[0](x0);
      const slope = numericDerivative(fns[0], x0);
      if (Number.isFinite(y0) && Number.isFinite(slope)) {
        const [xMin, xMax] = sample.xDomain;
        const [yMin, yMax] = sample.yDomain;
        const ySpan = Math.max(yMax - yMin, 1e-6);
        let tX1 = xMin;
        let tX2 = xMax;
        if (Math.abs(slope) > 1e-9) {
          const boundLow = yMin - ySpan;
          const boundHigh = yMax + ySpan;
          const xa = x0 + (boundLow - y0) / slope;
          const xb = x0 + (boundHigh - y0) / slope;
          tX1 = Math.max(xMin, Math.min(xa, xb));
          tX2 = Math.min(xMax, Math.max(xa, xb));
        }
        if (tX2 > tX1) {
          tangent = {
            x0,
            y0,
            slope,
            x1: tX1,
            y1: y0 + slope * (tX1 - x0),
            x2: tX2,
            y2: y0 + slope * (tX2 - x0),
          };
        }
      }
    }

    const shadePolygons: Array<Array<{ x: number; y: number }>> = [];
    if (visual.shade && fns.length > 0) {
      const fnIdx = visual.shade.fnIndex ?? 0;
      const fn = fns[fnIdx];
      const [xMin, xMax] = sample.xDomain;
      const [yMin, yMax] = sample.yDomain;
      const ySpan = Math.max(yMax - yMin, 1e-6);
      const from = clamp(visual.shade.from, xMin, xMax);
      const to = clamp(visual.shade.to, xMin, xMax);
      if (fn && to > from) {
        const steps = 96;
        const step = (to - from) / steps;
        let chunk: Array<{ x: number; y: number }> = [];
        for (let i = 0; i <= steps; i++) {
          const x = i === steps ? to : from + i * step;
          const y = fn(x);
          const valid = Number.isFinite(y) && y >= yMin - ySpan * 2.5 && y <= yMax + ySpan * 2.5;
          if (!valid) {
            if (chunk.length >= 2) shadePolygons.push(chunk);
            chunk = [];
            continue;
          }
          if (chunk.length > 0) {
            const prev = chunk[chunk.length - 1];
            if (Math.abs(y - prev.y) > ySpan * 1.2) {
              if (chunk.length >= 2) shadePolygons.push(chunk);
              chunk = [];
            }
          }
          chunk.push({ x, y });
        }
        if (chunk.length >= 2) shadePolygons.push(chunk);
      }
    }

    return { compiled, activeIndices, sample, resolvedPoints, tangent, shadePolygons };
  }, [visual, paramNames, paramValues, activeXDomain, activeTangentX, hiddenCurves]);

  const SVG_W = 560;
  const SVG_H = 320;
  const PAD_L = 54;
  const PAD_R = 22;
  const PAD_T = 20;
  const PAD_B = 40;
  const plotW = SVG_W - PAD_L - PAD_R;
  const plotH = SVG_H - PAD_T - PAD_B;

  const { compiled, activeIndices, sample, resolvedPoints, tangent, shadePolygons } = computed;
  const [xMin, xMax] = sample.xDomain;
  const [yMin, yMax] = sample.yDomain;
  const mapX = (x: number) => PAD_L + ((x - xMin) / (xMax - xMin)) * plotW;
  const mapY = (y: number) => PAD_T + ((yMax - y) / (yMax - yMin)) * plotH;

  const xAxisInView = yMin <= 0 && yMax >= 0;
  const yAxisInView = xMin <= 0 && xMax >= 0;
  const zeroY = mapY(0);
  const zeroX = mapX(0);

  const trigTicks = useMemo(() => {
    if (!compiled.some((c) => c.hasTrig)) return null;
    const ticks = piTicks(xMin, xMax);
    return ticks.length >= 3 ? ticks : null;
  }, [compiled, xMin, xMax]);

  const xTickEntries = trigTicks
    ? trigTicks
    : sample.xTicks.map((tick) => ({ value: tick, label: formatCompact(tick) }));

  const zoomDomain = (factor: number) => {
    const center = (activeXDomain[0] + activeXDomain[1]) * 0.5;
    const halfSpan = clamp((activeXDomain[1] - activeXDomain[0]) * 0.5 * factor, 0.25, 200);
    setDomainOverride([center - halfSpan, center + halfSpan]);
  };

  const toggleCurve = (idx: number) => {
    setHiddenCurves((prev) => {
      const visibleCount = compiled.filter((_, i) => !prev[i]).length;
      if (!prev[idx] && visibleCount <= 1) return prev;
      return { ...prev, [idx]: !prev[idx] };
    });
  };

  // Iterative vertical de-overlapping for annotated points.
  const laidOutPoints = useMemo(() => {
    const placed: Array<{
      x: number;
      y: number;
      px: number;
      py: number;
      textX: number;
      textY: number;
      textAnchor: "start" | "end";
      tag: string;
    }> = [];
    for (const pt of resolvedPoints) {
      const px = mapX(pt.x);
      const py = mapY(pt.y);
      const nearTop = py < PAD_T + 26;
      const nearRight = px > PAD_L + plotW - 95;
      let textY = nearTop ? py + 16 : py - 10;
      const textAnchor: "start" | "end" = nearRight ? "end" : "start";
      const textX = nearRight ? px - 8 : px + 8;
      for (let pass = 0; pass < 4; pass++) {
        const conflict = placed.find(
          (other) => Math.abs(other.textX - textX) < 110 && Math.abs(other.textY - textY) < 15,
        );
        if (!conflict) break;
        textY = conflict.textY + (textY < PAD_T + plotH * 0.5 ? 16 : -16);
      }
      textY = clamp(textY, PAD_T + 12, PAD_T + plotH - 6);
      const tag = pt.label
        ? `${pt.label} (${formatCompact(pt.x)}, ${formatCompact(pt.y)})`
        : `(${formatCompact(pt.x)}, ${formatCompact(pt.y)})`;
      placed.push({ x: pt.x, y: pt.y, px, py, textX, textY, textAnchor, tag });
    }
    return placed;
  }, [resolvedPoints, xMin, xMax, yMin, yMax]);

  const mathXFromEvent = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const svgX = ((event.clientX - rect.left) / rect.width) * SVG_W;
    const clampedX = clamp(svgX, PAD_L, PAD_L + plotW);
    return xMin + ((clampedX - PAD_L) / plotW) * (xMax - xMin);
  };

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const mathX = mathXFromEvent(event);
    if (mathX === null) return;
    setHoverX(mathX);
    if (tangentEnabled && draggingTangent.current) {
      setTangentXOverride(mathX);
    }
  };

  const handlePointerLeave = () => {
    draggingTangent.current = false;
    setHoverX(null);
  };

  const curvePhase = playback.playing ? phaseProgress(playback.progress, 0.05, 0.65) : 1;
  const shadePhase = playback.playing ? phaseProgress(playback.progress, 0.45, 0.85) : 1;
  const overlayPhase = playback.playing ? phaseProgress(playback.progress, 0.62, 1.0) : 1;

  const ariaLabel = `${visual.title}: đồ thị ${compiled.map((c) => c.expr).join(", ")} trên [${formatCompact(xMin)}, ${formatCompact(xMax)}]`;
  const baselineY = clamp(zeroY, PAD_T - plotH, PAD_T + plotH * 2);

  return (
    <div className={styles.stemPlot} data-stage={stageMode}>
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
            data-active={tangentEnabled}
            onClick={() => {
              setTangentEnabled((prev) => !prev);
            }}
          >
            Tiếp tuyến động
          </button>
        </div>
        <div className={styles.controlGroup}>
          <button
            type="button"
            className={styles.visualActionBtn}
            aria-label="Phóng to đồ thị"
            onClick={() => zoomDomain(0.65)}
          >
            + Phóng to
          </button>
          <button
            type="button"
            className={styles.visualActionBtn}
            aria-label="Thu nhỏ đồ thị"
            onClick={() => zoomDomain(1.5)}
          >
            - Thu nhỏ
          </button>
          {domainOverride && (
            <button
              type="button"
              className={styles.visualActionBtn}
              onClick={() => setDomainOverride(null)}
            >
              Đặt lại góc nhìn
            </button>
          )}
        </div>
      </div>

      <div className={styles.formulaBar} aria-live="polite">
        {hoverX !== null ? (
          <>
            <span className={styles.readoutCoord}>x = {formatCompact(hoverX)}</span>
            {compiled.map((curve, idx) => {
              if (hiddenCurves[idx]) return null;
              const val = curve.fn(hoverX);
              return (
                <span key={idx} className={styles.readoutItem} data-tone={curve.tone}>
                  <span className={styles.swatchDot} />
                  <span>{curve.label}: {formatCompact(val)}</span>
                </span>
              );
            })}
          </>
        ) : tangent ? (
          <>
            <VisualTex tex={`f(x) = ${exprToTex(compiled[0]?.expr ?? "")}`} className={styles.formulaItem} />
            <span className={styles.formulaSep}>·</span>
            <VisualTex
              tex={`f'(${formatCompact(tangent.x0)}) = ${formatCompact(tangent.slope)}`}
              className={styles.formulaAccent}
            />
            <span className={styles.formulaHint}>(kéo trên đồ thị để dời tiếp tuyến)</span>
          </>
        ) : (
          <>
            {compiled[0] && (
              <VisualTex tex={`f(x) = ${exprToTex(compiled[0].expr)}`} className={styles.formulaItem} />
            )}
            <span className={styles.formulaHint}>Di chuột trên đồ thị để xem tọa độ (x, y)</span>
          </>
        )}
      </div>

      <svg
        ref={svgRef}
        className={styles.stemSvg}
        data-interactive={tangentEnabled ? "grab" : undefined}
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        role="img"
        aria-label={ariaLabel}
        onPointerDown={(event) => {
          if (!tangentEnabled) return;
          const mathX = mathXFromEvent(event);
          if (mathX === null) return;
          draggingTangent.current = true;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setTangentXOverride(mathX);
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => {
          draggingTangent.current = false;
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        }}
        onPointerLeave={handlePointerLeave}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={PAD_L} y={PAD_T} width={plotW} height={plotH} />
          </clipPath>
          {(["primary", "secondary", "info", "warn", "neutral"] as const).map((tone) => {
            const colorVar = `var(--stage-${tone})`;
            return (
              <linearGradient
                key={tone}
                id={`${clipId}-shade-${tone}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" style={{ stopColor: colorVar, stopOpacity: 0.3 }} />
                <stop offset="100%" style={{ stopColor: colorVar, stopOpacity: 0.04 }} />
              </linearGradient>
            );
          })}
        </defs>

        <rect
          x={PAD_L}
          y={PAD_T}
          width={plotW}
          height={plotH}
          rx={10}
          className={styles.plotBg}
        />

        {xTickEntries.map((tick) => {
          const sx = mapX(tick.value);
          return (
            <g key={`xt-${tick.value}-${tick.label}`}>
              <line
                x1={sx}
                y1={PAD_T}
                x2={sx}
                y2={PAD_T + plotH}
                className={styles.gridLine}
              />
              <line
                x1={sx}
                y1={PAD_T + plotH}
                x2={sx}
                y2={PAD_T + plotH + 4}
                className={styles.tickMark}
              />
              <text
                x={sx}
                y={PAD_T + plotH + 17}
                textAnchor="middle"
                className={styles.tickLabel}
              >
                {tick.label}
              </text>
            </g>
          );
        })}

        {sample.yTicks.map((tick) => {
          const sy = mapY(tick);
          return (
            <g key={`yt-${tick}`}>
              <line
                x1={PAD_L}
                y1={sy}
                x2={PAD_L + plotW}
                y2={sy}
                className={styles.gridLine}
              />
              <line
                x1={PAD_L - 4}
                y1={sy}
                x2={PAD_L}
                y2={sy}
                className={styles.tickMark}
              />
              <text
                x={PAD_L - 8}
                y={sy + 4}
                textAnchor="end"
                className={styles.tickLabel}
              >
                {formatCompact(tick)}
              </text>
            </g>
          );
        })}

        {xAxisInView && (
          <line
            x1={PAD_L}
            y1={zeroY}
            x2={PAD_L + plotW}
            y2={zeroY}
            className={styles.axisLine}
          />
        )}
        {yAxisInView && (
          <line
            x1={zeroX}
            y1={PAD_T}
            x2={zeroX}
            y2={PAD_T + plotH}
            className={styles.axisLine}
          />
        )}

        <g clipPath={`url(#${clipId})`}>
          {shadePolygons.map((chunk, idx) => {
            const firstX = mapX(chunk[0].x).toFixed(2);
            const lastX = mapX(chunk[chunk.length - 1].x).toFixed(2);
            const pts = [
              `${firstX},${baselineY.toFixed(2)}`,
              ...chunk.map((p) => `${mapX(p.x).toFixed(2)},${mapY(p.y).toFixed(2)}`),
              `${lastX},${baselineY.toFixed(2)}`,
            ].join(" ");
            const shadeTone = compiled[visual.shade?.fnIndex ?? 0]?.tone ?? "primary";
            return (
              <polygon
                key={`shade-${idx}`}
                points={pts}
                className={styles.shadeArea}
                data-tone={shadeTone}
                style={{ fill: `url(#${clipId}-shade-${shadeTone})`, fillOpacity: shadePhase }}
              />
            );
          })}

          {tangent && (
            <line
              x1={mapX(tangent.x1)}
              y1={mapY(tangent.y1)}
              x2={mapX(tangent.x2)}
              y2={mapY(tangent.y2)}
              className={styles.tangentLine}
              data-role="tangent"
              style={{ opacity: overlayPhase }}
            />
          )}

          {sample.curves.map((curveSample, sampleIdx) => {
            const origIdx = activeIndices[sampleIdx] ?? sampleIdx;
            const tone = compiled[origIdx]?.tone ?? "primary";
            return curveSample.segments.map((segment, segIdx) => {
              const ptStr = segment
                .map((pt) => `${mapX(pt.x).toFixed(2)},${mapY(pt.y).toFixed(2)}`)
                .join(" ");
              const dashProps = playback.playing
                ? { pathLength: 1, strokeDasharray: "1", strokeDashoffset: 1 - curvePhase }
                : undefined;
              return (
                <g key={`curve-${origIdx}-${segIdx}`}>
                  <polyline
                    points={ptStr}
                    className={styles.curveGlow}
                    data-tone={tone}
                    {...dashProps}
                  />
                  <polyline
                    points={ptStr}
                    className={styles.curveLine}
                    data-tone={tone}
                    {...dashProps}
                  />
                </g>
              );
            });
          })}

          {tangent && (
            <g style={{ opacity: overlayPhase }}>
              <circle cx={mapX(tangent.x0)} cy={mapY(tangent.y0)} r={9} className={styles.probeHalo} />
              <circle
                cx={mapX(tangent.x0)}
                cy={mapY(tangent.y0)}
                r={4.5}
                className={styles.tangentDot}
              />
            </g>
          )}

          {laidOutPoints.map((pt, idx) => (
            <g key={`pt-${idx}`} data-role="plot-point" style={{ opacity: overlayPhase }}>
              <circle cx={pt.px} cy={pt.py} r={4.5} className={styles.pointDot} />
              <text
                x={pt.textX}
                y={pt.textY}
                textAnchor={pt.textAnchor}
                className={styles.pointLabel}
              >
                {pt.tag}
              </text>
            </g>
          ))}

          {hoverX !== null && (
            <g className={styles.crosshairGroup} pointerEvents="none">
              <line
                x1={mapX(hoverX)}
                y1={PAD_T}
                x2={mapX(hoverX)}
                y2={PAD_T + plotH}
                className={styles.crosshairLine}
              />
              {compiled.map((curve, idx) => {
                if (hiddenCurves[idx]) return null;
                const y = curve.fn(hoverX);
                if (!Number.isFinite(y) || y < yMin || y > yMax) return null;
                return (
                  <g key={`hover-${idx}`}>
                    <circle
                      cx={mapX(hoverX)}
                      cy={mapY(y)}
                      r={9}
                      className={styles.hoverHalo}
                      data-tone={curve.tone}
                    />
                    <circle
                      cx={mapX(hoverX)}
                      cy={mapY(y)}
                      r={4.5}
                      className={styles.hoverDot}
                      data-tone={curve.tone}
                    />
                  </g>
                );
              })}
            </g>
          )}
        </g>

        <text
          x={PAD_L + plotW}
          y={SVG_H - 6}
          textAnchor="end"
          className={styles.axisName}
        >
          {visual.xLabel}
        </text>
        <text
          x={PAD_L + 4}
          y={PAD_T - 6}
          textAnchor="start"
          className={styles.axisName}
        >
          {visual.yLabel}
        </text>
      </svg>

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
        {compiled.map((curve, idx) => (
          <button
            key={`leg-${idx}`}
            type="button"
            className={`${styles.legendItem} ${styles.legendToggle}`}
            data-tone={curve.tone}
            data-hidden={Boolean(hiddenCurves[idx])}
            aria-pressed={!hiddenCurves[idx]}
            onClick={() => toggleCurve(idx)}
          >
            <span className={styles.legendLine} />
            <span>{curve.label}</span>
          </button>
        ))}
        {visual.shade && (
          <span
            className={styles.legendItem}
            data-tone={compiled[visual.shade.fnIndex ?? 0]?.tone ?? "primary"}
          >
            <span className={styles.legendShade} />
            <span>
              Miền tô [{formatCompact(visual.shade.from)}, {formatCompact(visual.shade.to)}]
            </span>
          </span>
        )}
        {tangent && (
          <span className={styles.legendItem} data-tone="warn">
            <span className={styles.legendDashed} />
            <span>
              Tiếp tuyến tại x = {formatCompact(tangent.x0)} (k = {formatCompact(tangent.slope)})
            </span>
          </span>
        )}
      </div>
    </div>
  );
}

function VectorDiagram({
  visual,
  svgRef,
  stageMode = "cinema",
}: {
  visual: VectorVisual;
  svgRef?: RefObject<SVGSVGElement | null>;
  stageMode?: StageMode;
}) {
  const SVG_W = 540;
  const SVG_H = 330;
  const PAD = 48;

  const hasBody = visual.bodyLabel !== undefined || visual.planeAngle !== undefined;
  const [angleOverride, setAngleOverride] = useState<number | null>(null);
  const angle = angleOverride ?? visual.planeAngle ?? 0;
  const playback = useManimPlayback(1800);
  const growFactor = playback.playing ? phaseProgress(playback.progress, 0.08, 0.92) : 1;

  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  for (const v of visual.vectors) {
    minX = Math.min(minX, v.x, v.x + v.dx);
    maxX = Math.max(maxX, v.x, v.x + v.dx);
    minY = Math.min(minY, v.y, v.y + v.dy);
    maxY = Math.max(maxY, v.y, v.y + v.dy);
  }

  const rawSpanX = Math.max(maxX - minX, 2);
  const rawSpanY = Math.max(maxY - minY, 2);
  const padX = Math.max(rawSpanX * 0.25, 0.75);
  const padY = Math.max(rawSpanY * 0.25, 0.75);
  const boundMinX = minX - padX;
  const boundMaxX = maxX + padX;
  const boundMinY = minY - padY;
  const boundMaxY = maxY + padY;

  const midX = (boundMinX + boundMaxX) * 0.5;
  const midY = (boundMinY + boundMaxY) * 0.5;
  const scale = Math.min(
    (SVG_W - PAD * 2) / Math.max(boundMaxX - boundMinX, 1e-3),
    (SVG_H - PAD * 2) / Math.max(boundMaxY - boundMinY, 1e-3),
  );

  const cx = SVG_W * 0.5;
  const cy = SVG_H * 0.5;
  const mapX = (x: number) => cx + (x - midX) * scale;
  const mapY = (y: number) => cy - (y - midY) * scale;

  const visXMin = midX - (cx - 16) / scale;
  const visXMax = midX + (SVG_W - cx - 16) / scale;
  const visYMin = midY - (SVG_H - cy - 16) / scale;
  const visYMax = midY + (cy - 16) / scale;

  const xTicks = visual.grid ? niceTicks(visXMin, visXMax, 7) : [];
  const yTicks = visual.grid ? niceTicks(visYMin, visYMax, 6) : [];

  const ox = mapX(0);
  const oy = mapY(0);
  const boxW = 54;
  const boxH = 34;
  const planeHalfLen = 175;
  const planeYOffset = boxH * 0.5;
  const hatchOffsets = [-145, -115, -85, -55, -25, 5, 35, 65, 95, 125, 155];

  const ariaParts = [visual.title];
  if (visual.planeAngle !== undefined) {
    ariaParts.push(`mặt phẳng góc ${formatCompact(angle)} độ`);
  }
  ariaParts.push(
    visual.vectors
      .map((v) => `${v.label}(${formatCompact(v.dx)}, ${formatCompact(v.dy)})`)
      .join(", "),
  );

  const arrowGeometry = useMemo(() => {
    const placedLabels: Array<{ x: number; y: number }> = [];
    return visual.vectors.map((vec, idx) => {
      const tone = vec.tone ?? DEFAULT_VECTOR_TONES[idx % DEFAULT_VECTOR_TONES.length];
      const x1 = mapX(vec.x);
      const y1 = mapY(vec.y);
      const x2 = x1 + (mapX(vec.x + vec.dx) - x1) * growFactor;
      const y2 = y1 + (mapY(vec.y + vec.dy) - y1) * growFactor;
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 1) return null;

      const ux = (x2 - x1) / len;
      const uy = (y2 - y1) / len;
      const headLen = Math.min(13, Math.max(7, len * 0.28));
      const headHalfW = headLen * 0.44;
      const shaftEndX = x2 - ux * headLen * 0.82;
      const shaftEndY = y2 - uy * headLen * 0.82;
      const baseX = x2 - ux * headLen;
      const baseY = y2 - uy * headLen;
      const leftX = baseX - uy * headHalfW;
      const leftY = baseY + ux * headHalfW;
      const rightX = baseX + uy * headHalfW;
      const rightY = baseY - ux * headHalfW;

      let labelX = clamp(x2 + ux * 14 - uy * 6, 26, SVG_W - 26);
      let labelY = clamp(y2 + uy * 14 + ux * 6 + 4, 24, SVG_H - 18);
      for (let pass = 0; pass < 4; pass++) {
        const hit = placedLabels.find((p) => Math.abs(p.x - labelX) < 38 && Math.abs(p.y - labelY) < 16);
        if (!hit) break;
        labelY = clamp(labelY + (labelY < SVG_H * 0.5 ? -15 : 15), 22, SVG_H - 16);
        labelX = clamp(labelX + (ux >= 0 ? 12 : -12), 26, SVG_W - 26);
      }
      placedLabels.push({ x: labelX, y: labelY });

      return {
        vec,
        tone,
        x1,
        y1,
        x2,
        y2,
        shaftEndX,
        shaftEndY,
        leftX,
        leftY,
        rightX,
        rightY,
        labelX,
        labelY,
      };
    });
  }, [visual.vectors, midX, midY, scale, growFactor]);

  return (
    <div className={styles.stemPlot} data-stage={stageMode}>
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
        </div>
      </div>
      <svg
        ref={svgRef}
        className={styles.stemSvg}
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        role="img"
        aria-label={ariaParts.join(": ")}
      >
        <rect
          x={8}
          y={8}
          width={SVG_W - 16}
          height={SVG_H - 16}
          rx={8}
          className={styles.plotBg}
        />

        {visual.grid && (
          <g data-role="vector-grid">
            {xTicks.map((tick) => {
              const sx = mapX(tick);
              return (
                <g key={`vxt-${tick}`}>
                  <line x1={sx} y1={14} x2={sx} y2={SVG_H - 14} className={styles.gridLine} />
                  {tick !== 0 && oy >= 24 && oy <= SVG_H - 24 && (
                    <text x={sx} y={oy + 14} textAnchor="middle" className={styles.tickLabel}>
                      {formatCompact(tick)}
                    </text>
                  )}
                </g>
              );
            })}
            {yTicks.map((tick) => {
              const sy = mapY(tick);
              return (
                <g key={`vyt-${tick}`}>
                  <line x1={14} y1={sy} x2={SVG_W - 14} y2={sy} className={styles.gridLine} />
                  {tick !== 0 && ox >= 28 && ox <= SVG_W - 28 && (
                    <text x={ox - 7} y={sy + 4} textAnchor="end" className={styles.tickLabel}>
                      {formatCompact(tick)}
                    </text>
                  )}
                </g>
              );
            })}
            {oy >= 14 && oy <= SVG_H - 14 && (
              <g>
                <line x1={16} y1={oy} x2={SVG_W - 18} y2={oy} className={styles.axisLine} />
                <polygon
                  points={`${SVG_W - 12},${oy} ${SVG_W - 21},${oy - 4} ${SVG_W - 21},${oy + 4}`}
                  className={styles.axisArrow}
                />
                <text x={SVG_W - 18} y={oy - 8} textAnchor="end" className={styles.axisName}>
                  x
                </text>
              </g>
            )}
            {ox >= 14 && ox <= SVG_W - 14 && (
              <g>
                <line x1={ox} y1={SVG_H - 16} x2={ox} y2={18} className={styles.axisLine} />
                <polygon
                  points={`${ox},12 ${ox - 4},21 ${ox + 4},21`}
                  className={styles.axisArrow}
                />
                <text x={ox + 9} y={24} textAnchor="start" className={styles.axisName}>
                  y
                </text>
              </g>
            )}
          </g>
        )}

        {hasBody && (
          <g data-role="vector-plane">
            {Math.abs(angle) > 0.1 && (() => {
              const rad = (angle * Math.PI) / 180;
              const anchorX = ox - Math.cos(rad) * 110 + Math.sin(rad) * planeYOffset;
              const anchorY = oy + Math.sin(rad) * 110 + Math.cos(rad) * planeYOffset;
              const refLen = 84;
              const arcR = 38;
              const arcEndX = anchorX + Math.cos(rad) * arcR;
              const arcEndY = anchorY - Math.sin(rad) * arcR;
              const sweepFlag = angle > 0 ? 0 : 1;
              return (
                <g data-role="plane-angle">
                  <line
                    x1={anchorX}
                    y1={anchorY}
                    x2={anchorX + refLen}
                    y2={anchorY}
                    className={styles.angleRefLine}
                  />
                  <path
                    d={`M ${anchorX + arcR} ${anchorY} A ${arcR} ${arcR} 0 0 ${sweepFlag} ${arcEndX.toFixed(2)} ${arcEndY.toFixed(2)}`}
                    className={styles.angleArc}
                  />
                  <text
                    x={anchorX + arcR + 14}
                    y={anchorY + (angle > 0 ? -8 : 16)}
                    className={styles.angleLabel}
                  >
                    {formatCompact(Math.abs(angle))}&deg;
                  </text>
                </g>
              );
            })()}

            <g transform={`rotate(${-angle} ${ox} ${oy})`}>
              <line
                x1={ox - planeHalfLen}
                y1={oy + planeYOffset}
                x2={ox + planeHalfLen}
                y2={oy + planeYOffset}
                className={styles.planeLine}
              />
              {hatchOffsets.map((dx) => (
                <line
                  key={`hatch-${dx}`}
                  x1={ox + dx}
                  y1={oy + planeYOffset}
                  x2={ox + dx - 8}
                  y2={oy + planeYOffset + 10}
                  className={styles.planeHatch}
                />
              ))}
              <rect
                x={ox - boxW * 0.5}
                y={oy - boxH * 0.5}
                width={boxW}
                height={boxH}
                rx={6}
                className={styles.bodyBox}
              />
              {visual.bodyLabel && (
                <text
                  x={ox}
                  y={oy + 5}
                  textAnchor="middle"
                  className={styles.bodyLabel}
                >
                  {visual.bodyLabel}
                </text>
              )}
            </g>
          </g>
        )}

        {arrowGeometry.map((geom, idx) => {
          if (!geom) return null;
          const { vec, tone, x1, y1, x2, y2, shaftEndX, shaftEndY, leftX, leftY, rightX, rightY, labelX, labelY } = geom;
          return (
            <g key={`vec-${idx}`} className={styles.vectorGroup} data-tone={tone} data-role="vector-arrow">
              {!hasBody && (Math.abs(vec.x) > 1e-9 || Math.abs(vec.y) > 1e-9) && (
                <circle cx={x1} cy={y1} r={3.5} className={styles.vectorHead} />
              )}
              <line
                x1={x1}
                y1={y1}
                x2={shaftEndX}
                y2={shaftEndY}
                className={styles.vectorShaft}
              />
              <polygon
                points={`${x2.toFixed(2)},${y2.toFixed(2)} ${leftX.toFixed(2)},${leftY.toFixed(2)} ${rightX.toFixed(2)},${rightY.toFixed(2)}`}
                className={styles.vectorHead}
              />
              <text
                x={labelX}
                y={labelY}
                textAnchor="middle"
                className={styles.vectorLabel}
              >
                {vec.label}
              </text>
            </g>
          );
        })}

        <circle cx={ox} cy={oy} r={3} className={styles.originDot} />
      </svg>

      {visual.planeAngle !== undefined && (
        <div className={styles.sliderGroup}>
          <div className={styles.sliderRow}>
            <span>
              Góc nghiêng α = <strong>{formatCompact(angle)}°</strong>
            </span>
            <input
              type="range"
              min={0}
              max={60}
              step={1}
              value={angle}
              onChange={(event) => setAngleOverride(Number(event.target.value))}
            />
            {angleOverride !== null && (
              <button
                type="button"
                className={styles.visualActionBtn}
                onClick={() => setAngleOverride(null)}
              >
                Đặt lại
              </button>
            )}
          </div>
        </div>
      )}

      <div className={styles.legend}>
        {visual.vectors.map((vec, idx) => {
          const tone = vec.tone ?? DEFAULT_VECTOR_TONES[idx % DEFAULT_VECTOR_TONES.length];
          const mag = Math.hypot(vec.dx, vec.dy);
          const hasTail = !hasBody && (Math.abs(vec.x) > 1e-9 || Math.abs(vec.y) > 1e-9);
          return (
            <span key={`vleg-${idx}`} className={styles.legendItem} data-tone={tone}>
              <span className={styles.legendLine} />
              <span>
                {vec.label} = ({formatCompact(vec.dx)}, {formatCompact(vec.dy)})
                {hasTail ? ` tại (${formatCompact(vec.x)}, ${formatCompact(vec.y)})` : ""}, |{vec.label}| = {formatCompact(mag)}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

function LinePlot({ visual }: { visual: Line }) {
  const { points, xLabel, yLabel } = visual;
  const xMin = points[0].x;
  const xMax = points[points.length - 1].x;
  const yMin = Math.min(...points.map((p) => p.y));
  const yMax = Math.max(...points.map((p) => p.y));
  const plotX = (x: number) => 4 + ((x - xMin) / (xMax - xMin)) * 292;
  const plotY = (y: number) => yMin === yMax ? 60 : 116 - ((y - yMin) / (yMax - yMin)) * 112;
  const positions = points.map(({ x, y }) => plotX(x) + "," + plotY(y));

  return <div className={styles.line}>
    <div>{yLabel}</div>
    <div className={styles.plot}>
      <div className={styles.yScale} aria-hidden="true" data-flat={yMin === yMax}>
        <span>{formatNumber(yMax)}</span>
        {yMin !== yMax && <span>{formatNumber(yMin)}</span>}
      </div>
      <svg viewBox="0 0 300 120" preserveAspectRatio="none" aria-hidden="true">
        <line x1="4" y1="4" x2="4" y2="116" />
        <line x1="4" y1="116" x2="296" y2="116" />
        {yMin < 0 && yMax > 0 && <line className={styles.zero} x1="4" y1={plotY(0)} x2="296" y2={plotY(0)} />}
        {xMin < 0 && xMax > 0 && <line className={styles.zero} x1={plotX(0)} y1="4" x2={plotX(0)} y2="116" />}
        <polyline points={positions.join(" ")} />
      </svg>
      <div className={styles.xScale} aria-hidden="true">
        <span>{formatNumber(xMin)}</span>
        <span>{formatNumber(xMax)}</span>
      </div>
    </div>
    <div className={styles.xLabel}>{xLabel}</div>
    <table>
      <caption className={styles.srOnly}>Dữ liệu của đồ thị</caption>
      <thead><tr><th scope="col">{xLabel}</th><th scope="col">{yLabel}</th></tr></thead>
      <tbody>{points.map(({ x, y }) => <tr key={x}>
        <td>{formatNumber(x)}</td><td>{formatNumber(y)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function ConceptDiagram({ visual }: { visual: Concept }) {
  return <div className={styles.concept}>
    <strong className={styles.conceptCenter}>{visual.center}</strong>
    <ul className={styles.conceptBranches}>
      {visual.items.map((item, index) => <li key={index}><strong>{item.label}</strong><span>{item.detail}</span></li>)}
    </ul>
  </div>;
}

export function ChatVisualLoading() {
  return (
    <div className={styles.loadingVisual} role="status">
      <span>Đang dựng hình minh họa...</span>
      <div className={styles.loadingBars} aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}

const SVG_EXPORT_TYPES = new Set<Visual["type"]>([
  "plot",
  "vector",
  "contour",
  "transform2d",
  "parametric",
]);

export function ChatVisual({ visual }: { visual: Visual }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const backdropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [stageMode, setStageMode] = useState<StageMode>("cinema");
  const scale = visual.type === "bar" ? (Math.max(...visual.items.map((item) => Math.abs(item.value))) || 1) : 1;
  const divided = visual.type === "bar" && visual.items.some((item) => item.value < 0);
  const canExport = SVG_EXPORT_TYPES.has(visual.type);

  const handleBackdropCanvas = (canvas: HTMLCanvasElement | null) => {
    backdropCanvasRef.current = canvas;
  };

  return <figure className={styles.visual}>
    <div className={styles.visualHeader}>
      <figcaption>{visual.title}</figcaption>
      {canExport && (
        <div className={styles.visualActions}>
          <button
            type="button"
            className={styles.visualActionBtn}
            onClick={() => setStageMode((m) => (m === "cinema" ? "paper" : "cinema"))}
          >
            {stageMode === "cinema" ? "Nền sáng" : "Sân khấu tối"}
          </button>
          <button
            type="button"
            className={styles.visualActionBtn}
            onClick={() => downloadSvgVisual(svgRef.current, visual.title, false, stageRef.current)}
          >
            Tải SVG
          </button>
          <button
            type="button"
            className={styles.visualActionBtn}
            onClick={() =>
              downloadSvgVisual(
                svgRef.current,
                visual.title,
                true,
                stageRef.current,
                backdropCanvasRef.current,
              )
            }
          >
            Tải PNG
          </button>
        </div>
      )}
    </div>
    {visual.type === "plot" ||
    visual.type === "vector" ||
    visual.type === "contour" ||
    visual.type === "transform2d" ||
    visual.type === "parametric" ? (
      <div ref={stageRef} className={styles.stageFrame} data-stage={stageMode}>
        {visual.type === "plot" ? <FunctionPlot visual={visual} svgRef={svgRef} stageMode={stageMode} /> :
          visual.type === "vector" ? <VectorDiagram visual={visual} svgRef={svgRef} stageMode={stageMode} /> :
          visual.type === "contour" ? (
            <ContourPlot
              visual={visual}
              svgRef={svgRef}
              stageMode={stageMode}
              onBackdropCanvas={handleBackdropCanvas}
            />
          ) : visual.type === "transform2d" ? (
            <Transform2DDiagram visual={visual} svgRef={svgRef} stageMode={stageMode} />
          ) : (
            <ParametricPlot visual={visual} svgRef={svgRef} stageMode={stageMode} />
          )}
      </div>
    ) : visual.type === "concept" ? <ConceptDiagram visual={visual} /> :
      visual.type === "line" ? <LinePlot visual={visual} /> :
      visual.type === "flow" ? <ol className={styles.flow}>
        {visual.steps.map((step, index) => <li key={index}>{step}</li>)}
      </ol> : <ul className={styles.chart} data-divided={divided}>
        {visual.items.map((item, index) => <li key={index}>
          <span>{item.label}</span>
          <span className={styles.axis} aria-hidden="true">
            <span className={styles.bar} data-negative={item.value < 0}
              style={{ width: Math.abs(item.value) / scale * (divided ? 50 : 100) + "%" }} />
          </span>
          <span>{formatNumber(item.value)}</span>
        </li>)}
      </ul>}
  </figure>;
}
