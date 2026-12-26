/**
 * NYAHR Dynamic Shadows — Pure-Math Multi-Source Light & Shadow Solver
 *
 * Combines:
 * 1. Foundry `canvas.effects.lightSources` point lights (Top-K pruning: 1-3 lights).
 * 2. Soft integration with `nyahr-linear-lights` linear beam segments (zero hard dep).
 * 3. Scene-level directional sunlight/moonlight (`azimuthDeg`, `elevationDeg`, `intensity`).
 * 4. Token height, elevation, Foundry v14 `levelId` isolation, and `nyahr-tactical-terrain`
 *    (plus legacy `wall-height`) wall-height truncation to prevent infinite/piercing shadows.
 *
 * Zero PIXI or DOM dependencies — 100% deterministic and unit-testable in Node.
 */

import {
  DEFAULT_SUNLIGHT_CONFIG,
  LEGACY_WALL_HEIGHT_SCOPE,
  LINEAR_LIGHTS_MODULE_ID,
  PF2E_SIZE_HEIGHT_FT,
  TACTICAL_TERRAIN_MODULE_ID,
  clamp,
  hexTintToInt,
  normalizeHexTint,
  normalizeSunlightConfig
} from "../constants.js";
import {
  matchesActiveLevel,
  resolveActorNonInstantiating,
  resolveLevelId
} from "./token-filter.js";

const DEG_TO_RAD = Math.PI / 180;
const EPS = 1e-6;
const MIN_LIGHT_DIST_PX = 6;
const BASE_SHADOW_TINT = 0x0b101b;

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function iterateCollection(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (collection instanceof Map || collection instanceof Set) return Array.from(collection.values());
  if (typeof collection.values === "function") {
    try {
      return Array.from(collection.values());
    } catch (_err) {
      return [];
    }
  }
  if (typeof collection === "object") return Object.values(collection);
  return [];
}

function normalizeGridDistanceFt(sceneOrCanvas) {
  const scene = sceneOrCanvas?.scene ?? sceneOrCanvas;
  const d = Number(scene?.grid?.distance ?? scene?.dimensions?.distance ?? 5);
  return Number.isFinite(d) && d > 0 ? d : 5;
}

function normalizeGridSizePx(sceneOrCanvas) {
  const scene = sceneOrCanvas?.scene ?? sceneOrCanvas;
  const gs = Number(scene?.grid?.size ?? scene?.dimensions?.size ?? 100);
  return Number.isFinite(gs) && gs > 0 ? gs : 100;
}

function isSourceAnimated(source) {
  const animType = source?.data?.animation?.type
    ?? source?.object?.document?.config?.light?.animation?.type
    ?? source?.object?.document?.config?.animation?.type
    ?? source?.document?.config?.animation?.type
    ?? source?.config?.animation?.type
    ?? source?.animation?.type
    ?? "";
  const key = String(animType ?? "").trim().toLowerCase();
  return Boolean(key && key !== "none" && key !== "solid" && key !== "static");
}

function hashStringPhase(seed) {
  const s = String(seed ?? "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 6283) * 0.001;
}

function computeOpticalIntensity(alpha, luminosity = 0.5) {
  const a = clamp(alpha, 0.05, 1);
  const lum = Number.isFinite(Number(luminosity)) ? Number(luminosity) : 0.5;
  return clamp(0.45 + a * 0.55 + Math.max(0, lum) * 0.35, 0.2, 1.35);
}

export function blendShadowTint(lightTintHex, strength = 0.36) {
  const base = BASE_SHADOW_TINT;
  const br = (base >> 16) & 255;
  const bg = (base >> 8) & 255;
  const bb = base & 255;

  const lightInt = hexTintToInt(lightTintHex, base);
  const lr = (lightInt >> 16) & 255;
  const lg = (lightInt >> 8) & 255;
  const lb = lightInt & 255;

  // Natural complementary color shift: warm lights cast cool indigo shadows,
  // cool lights cast deep warm charcoal shadows while preserving high contrast.
  const invR = 255 - lr;
  const invG = 255 - lg;
  const invB = 255 - lb;
  const warmth = (lr - lb) / 255;

  const t = clamp(strength, 0, 0.6);
  const r = br * (1 - t) + invR * t * 0.28 + Math.max(0, -warmth) * t * 44;
  const g = bg * (1 - t) + invG * t * 0.24 + Math.max(0, -warmth) * t * 18;
  let b = bb * (1 - t) + invB * t * 0.36 + Math.max(0, warmth) * t * 46;
  if (warmth < 0) {
    b *= (1 - Math.min(0.45, -warmth * t * 0.8));
  }
  return (Math.round(clamp(r, 4, 255)) << 16)
    | (Math.round(clamp(g, 4, 255)) << 8)
    | Math.round(clamp(b, 4, 255));
}

/**
 * Read vertical bounds `{ bottom, top }` of a wall compatible with
 * `nyahr-tactical-terrain` and legacy `wall-height`.
 */
export function getWallHeightBoundsSafe(wallOrDoc) {
  const doc = wallOrDoc?.document ?? wallOrDoc;
  if (!doc || typeof doc !== "object") {
    return { bottom: -Infinity, top: Infinity, hasFiniteBounds: false };
  }
  const primary = doc.flags?.[TACTICAL_TERRAIN_MODULE_ID]?.wallHeight;
  const legacy = doc.flags?.[LEGACY_WALL_HEIGHT_SCOPE];
  const hasPrimary = Boolean(primary && typeof primary === "object" && ("bottom" in primary || "top" in primary));
  const hasLegacy = Boolean(legacy && typeof legacy === "object" && ("bottom" in legacy || "top" in legacy));
  const src = hasPrimary
    ? primary
    : hasLegacy
      ? legacy
      : (doc.wallHeight && typeof doc.wallHeight === "object" ? doc.wallHeight : null);

  if (!src) {
    return { bottom: -Infinity, top: Infinity, hasFiniteBounds: false };
  }

  const bottomVal = finiteOrNull(src.bottom);
  const topVal = finiteOrNull(src.top);
  const bottom = bottomVal === null ? -Infinity : bottomVal;
  const top = topVal === null ? Infinity : topVal;
  return {
    bottom,
    top,
    hasFiniteBounds: Number.isFinite(bottom) || Number.isFinite(top)
  };
}

/**
 * Resolve token height in feet using `nyahr-tactical-terrain`, legacy `wall-height`,
 * PF2e size code, or explicit fallback.
 */
export function getTokenHeightFt(tokenOrDoc, defaultHeightFt = 5, gameRef = globalThis.game) {
  if (!tokenOrDoc || typeof tokenOrDoc !== "object") return defaultHeightFt;
  const doc = tokenOrDoc.document ?? tokenOrDoc;

  const primaryH = finiteOrNull(doc.flags?.[TACTICAL_TERRAIN_MODULE_ID]?.tokenHeight);
  if (primaryH !== null && primaryH > 0) return primaryH;

  const legacyH = finiteOrNull(doc.flags?.[LEGACY_WALL_HEIGHT_SCOPE]?.tokenHeight);
  if (legacyH !== null && legacyH > 0) return legacyH;

  const directH = finiteOrNull(doc.tokenHeight ?? tokenOrDoc.tokenHeight);
  if (directH !== null && directH > 0) return directH;

  const actor = resolveActorNonInstantiating(tokenOrDoc, gameRef);
  const sizeRaw = actor?.system?.traits?.size?.value ?? actor?.system?.traits?.size ?? "";
  const sizeKey = String(sizeRaw ?? "").trim().toLowerCase();
  if (PF2E_SIZE_HEIGHT_FT[sizeKey]) return PF2E_SIZE_HEIGHT_FT[sizeKey];

  const widthCells = Number(doc.width ?? tokenOrDoc.width ?? 1);
  if (Number.isFinite(widthCells) && widthCells > 1) {
    return Math.min(20, widthCells * 5);
  }
  return defaultHeightFt;
}

/**
 * Closest point on segment AB to point P (clamped to [0, 1]).
 */
export function closestPointOnSegment(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= EPS) {
    const dx = px - x1;
    const dy = py - y1;
    return { x: x1, y: y1, t: 0, distSq: dx * dx + dy * dy, dist: Math.hypot(dx, dy) };
  }
  const t = clamp(((px - x1) * vx + (py - y1) * vy) / lenSq, 0, 1);
  const cx = x1 + vx * t;
  const cy = y1 + vy * t;
  const dx = px - cx;
  const dy = py - cy;
  const distSq = dx * dx + dy * dy;
  return { x: cx, y: cy, t, distSq, dist: Math.sqrt(distSq) };
}

/**
 * Ray-segment intersection: ray `O + t*D` (`t >= 0`), segment `A + u*(B-A)` (`u in [0,1]`).
 * Returns hit `t` or `Infinity`.
 */
export function intersectRaySegment(ox, oy, dx, dy, ax, ay, bx, by) {
  const sx = bx - ax;
  const sy = by - ay;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) <= EPS) return Infinity;
  const qpx = ax - ox;
  const qpy = ay - oy;
  const t = (qpx * sy - qpy * sx) / denom;
  if (t < 0) return Infinity;
  const u = (qpx * dy - qpy * dx) / denom;
  if (u < 0 || u > 1) return Infinity;
  return t;
}

function resolveLightRadiiPx(src, ownerDoc, pxPerFt) {
  // Foundry v14 PointLightSource: src.data.{externalRadius,bright,dim} and src.radius are already in pixels.
  // Document fields ownerDoc.config.{bright,dim} (or ownerDoc.light.*) are in grid distance units (ft).
  const srcBrightPx = finiteOrNull(src?.data?.bright);
  const srcDimPx = finiteOrNull(src?.data?.dim);
  const srcExternalPx = finiteOrNull(src?.data?.externalRadius);
  const srcRadiusPx = finiteOrNull(src?.radius);
  const hasPixelRadius = (srcBrightPx !== null && srcBrightPx > 0)
    || (srcDimPx !== null && srcDimPx > 0)
    || (srcExternalPx !== null && srcExternalPx > 0)
    || (srcRadiusPx !== null && srcRadiusPx > 0);

  if (hasPixelRadius) {
    const pxBright = srcBrightPx !== null && srcBrightPx > 0 ? srcBrightPx : 0;
    const pxDim = srcDimPx !== null && srcDimPx > 0 ? srcDimPx : 0;
    const pxExt = srcExternalPx !== null && srcExternalPx > 0 ? srcExternalPx : 0;
    const pxRad = srcRadiusPx !== null && srcRadiusPx > 0 ? srcRadiusPx : 0;
    const radiusPx = Math.max(pxRad, pxExt, pxBright, pxDim);
    const brightPx = pxBright > 0 ? pxBright : radiusPx * 0.5;
    return { radiusPx, brightPx };
  }

  const docBrightFt = finiteOrNull(ownerDoc?.config?.bright)
    ?? finiteOrNull(ownerDoc?.light?.bright)
    ?? finiteOrNull(ownerDoc?.bright)
    ?? 0;
  const docDimFt = finiteOrNull(ownerDoc?.config?.dim)
    ?? finiteOrNull(ownerDoc?.light?.dim)
    ?? finiteOrNull(ownerDoc?.dim)
    ?? 0;
  const maxFt = Math.max(0, docBrightFt, docDimFt);
  const radiusPx = maxFt > 0 ? maxFt * pxPerFt : 0;
  const brightPx = docBrightFt > 0 ? docBrightFt * pxPerFt : radiusPx * 0.5;
  return { radiusPx, brightPx };
}

/**
 * Extracts active point lights from Foundry `canvas.effects.lightSources`,
 * unsynced active `canvas.lighting.placeables`, and live GM `canvas.lighting.preview.children`.
 */
export function extractPointLights(canvasRef, {
  activeLevelId = null,
  allowCrossLevel = false,
  isGM = false
} = {}) {
  const recordsByKey = new Map();
  const docIdToKey = new Map();
  const gridSize = normalizeGridSizePx(canvasRef);
  const gridDist = normalizeGridDistanceFt(canvasRef);
  const pxPerFt = gridSize / gridDist;

  // 1. Primary source: Foundry canvas.effects.lightSources
  const sources = iterateCollection(canvasRef?.effects?.lightSources);
  for (let i = 0; i < sources.length; i += 1) {
    const src = sources[i];
    if (!src || src.active === false || src.disabled === true || src.suppressed === true) continue;
    if (src.isDarkness === true || src.data?.negative === true) continue;

    const owner = src.object ?? null;
    const ownerDoc = owner?.document ?? null;
    if (ownerDoc?.config?.negative === true || ownerDoc?.negative === true) continue;
    if (!isGM && ownerDoc?.hidden === true) continue;

    if (!allowCrossLevel && activeLevelId) {
      if (!matchesActiveLevel(src, activeLevelId) || !matchesActiveLevel(ownerDoc, activeLevelId)) continue;
    }

    const levelId = resolveLevelId(src) ?? resolveLevelId(ownerDoc) ?? null;
    const levels = src.levels ?? ownerDoc?.levels ?? null;

    const x = Number(src.x ?? src.data?.x ?? ownerDoc?.x);
    const y = Number(src.y ?? src.data?.y ?? ownerDoc?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

    const { radiusPx, brightPx } = resolveLightRadiiPx(src, ownerDoc, pxPerFt);
    if (radiusPx <= 4) continue;

    const elevation = Number(src.elevation ?? src.data?.elevation ?? ownerDoc?.elevation ?? 0) || 0;
    const lightHeightFt = finiteOrNull(ownerDoc?.flags?.[TACTICAL_TERRAIN_MODULE_ID]?.lightHeight)
      ?? finiteOrNull(src.heightFt)
      ?? (elevation + 8);
    const alpha = clamp(finiteOrNull(src.data?.alpha ?? ownerDoc?.config?.alpha ?? ownerDoc?.light?.alpha) ?? 0.5, 0.05, 1);
    const luminosity = finiteOrNull(src.data?.luminosity ?? ownerDoc?.config?.luminosity ?? ownerDoc?.light?.luminosity) ?? 0.5;
    const attenuation = clamp(finiteOrNull(src.data?.attenuation ?? ownerDoc?.config?.attenuation ?? ownerDoc?.light?.attenuation) ?? 0.5, 0, 1);
    const angle = clamp(finiteOrNull(src.data?.angle ?? ownerDoc?.config?.angle ?? ownerDoc?.light?.angle) ?? 360, 0, 360);
    const rotation = Number(src.data?.rotation ?? ownerDoc?.rotation ?? owner?.rotation ?? 0) || 0;
    const color = normalizeHexTint(src.data?.color ?? ownerDoc?.config?.color ?? ownerDoc?.light?.color ?? "#ffe4a8", "#ffe4a8");
    const shape = typeof src.shape?.contains === "function" ? src.shape : null;

    const id = String(src.sourceId ?? ownerDoc?.id ?? owner?.id ?? `pt_${i}`);
    const record = {
      id,
      kind: "point",
      x,
      y,
      radiusPx,
      brightPx,
      elevation,
      heightFt: lightHeightFt,
      alpha,
      luminosity,
      attenuation,
      angle,
      rotation,
      intensity: computeOpticalIntensity(alpha, luminosity),
      color,
      levelId,
      levels,
      shape,
      animated: isSourceAnimated(src)
    };
    recordsByKey.set(id, record);

    const ownerDocId = ownerDoc?.id ?? owner?.id;
    if (ownerDocId) {
      docIdToKey.set(String(ownerDocId), id);
    }
  }

  // 2. Fallback: active visible AmbientLight placeables not yet synced to lightSources
  const placeables = iterateCollection(canvasRef?.lighting?.placeables);
  for (let i = 0; i < placeables.length; i += 1) {
    const light = placeables[i];
    const doc = light?.document ?? light;
    if (!doc) continue;
    // A hidden AmbientLight document is switched off in Foundry for both GM and players
    if (doc.hidden === true) continue;
    if (light?.active === false || light?.disabled === true || light?.emitsLight === false) continue;
    if (light?.lightSource?.active === false || light?.lightSource?.disabled === true || light?.lightSource?.suppressed === true) continue;
    if (light?.isDarkness === true || doc.config?.negative === true || doc.negative === true) continue;

    const docId = String(doc.id ?? light?.id ?? "");
    const sourceKey = light?.sourceId ? String(light.sourceId) : "";
    if (
      (sourceKey && recordsByKey.has(sourceKey))
      || (docId && (docIdToKey.has(docId) || recordsByKey.has(docId) || recordsByKey.has(`AmbientLight.${docId}`)))
    ) {
      continue;
    }

    if (!allowCrossLevel && activeLevelId) {
      if (!matchesActiveLevel(light, activeLevelId) || !matchesActiveLevel(doc, activeLevelId)) continue;
    }

    const x = Number(light?.x ?? doc.x);
    const y = Number(light?.y ?? doc.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

    const { radiusPx, brightPx } = resolveLightRadiiPx(light?.lightSource ?? null, doc, pxPerFt);
    if (radiusPx <= 4) continue;

    const levelId = resolveLevelId(light) ?? resolveLevelId(doc) ?? null;
    const levels = doc.levels ?? light?.levels ?? null;
    const elevation = Number(doc.elevation ?? light?.elevation ?? 0) || 0;
    const lightHeightFt = finiteOrNull(doc.flags?.[TACTICAL_TERRAIN_MODULE_ID]?.lightHeight)
      ?? finiteOrNull(light?.heightFt)
      ?? (elevation + 8);
    const alpha = clamp(finiteOrNull(light?.lightSource?.data?.alpha ?? doc.config?.alpha ?? doc.alpha) ?? 0.5, 0.05, 1);
    const luminosity = finiteOrNull(light?.lightSource?.data?.luminosity ?? doc.config?.luminosity) ?? 0.5;
    const attenuation = clamp(finiteOrNull(light?.lightSource?.data?.attenuation ?? doc.config?.attenuation) ?? 0.5, 0, 1);
    const angle = clamp(finiteOrNull(light?.lightSource?.data?.angle ?? doc.config?.angle) ?? 360, 0, 360);
    const rotation = Number(doc.rotation ?? light?.rotation ?? 0) || 0;
    const color = normalizeHexTint(light?.lightSource?.data?.color ?? doc.config?.color ?? "#ffe4a8", "#ffe4a8");
    const shape = typeof light?.lightSource?.shape?.contains === "function" ? light.lightSource.shape : null;

    const key = sourceKey || (docId ? `AmbientLight.${docId}` : `amb_${i}`);
    recordsByKey.set(key, {
      id: key,
      kind: "point",
      x,
      y,
      radiusPx,
      brightPx,
      elevation,
      heightFt: lightHeightFt,
      alpha,
      luminosity,
      attenuation,
      angle,
      rotation,
      intensity: computeOpticalIntensity(alpha, luminosity),
      color,
      levelId,
      levels,
      shape,
      animated: isSourceAnimated(light?.lightSource ?? light)
    });
    if (docId) docIdToKey.set(docId, key);
  }

  // 3. Live drag / create preview lights (`canvas.lighting.preview.children`)
  const previews = iterateCollection(canvasRef?.lighting?.preview?.children);
  for (let i = 0; i < previews.length; i += 1) {
    const preview = previews[i];
    const doc = preview?.document ?? preview;
    if (!doc) continue;
    if (preview?.isDarkness === true || doc.config?.negative === true || doc.negative === true) continue;
    if (doc.hidden === true || preview?.hidden === true) continue;

    if (!allowCrossLevel && activeLevelId) {
      if (!matchesActiveLevel(preview, activeLevelId) || !matchesActiveLevel(doc, activeLevelId)) continue;
    }

    const x = finiteOrNull(preview?.x) ?? finiteOrNull(doc.x);
    const y = finiteOrNull(preview?.y) ?? finiteOrNull(doc.y);
    if (x === null || y === null) continue;

    const previewSrc = preview?.lightSource ?? null;
    const { radiusPx: rawRadiusPx, brightPx: rawBrightPx } = resolveLightRadiiPx(previewSrc, doc, pxPerFt);
    const fallbackPreviewRad = finiteOrNull(preview?.radius);
    const radiusPx = rawRadiusPx > 4 ? rawRadiusPx : (fallbackPreviewRad !== null && fallbackPreviewRad > 4 ? fallbackPreviewRad : 0);
    const brightPx = rawBrightPx > 0 ? rawBrightPx : radiusPx * 0.5;
    if (radiusPx <= 4) continue;

    const origId = String(preview?._original?.document?.id ?? preview?._original?.id ?? doc.id ?? preview?.id ?? "");
    const existingKey = origId
      ? (docIdToKey.get(origId)
        ?? (recordsByKey.has(origId) ? origId : (recordsByKey.has(`AmbientLight.${origId}`) ? `AmbientLight.${origId}` : null)))
      : null;

    const levelId = resolveLevelId(preview) ?? resolveLevelId(doc) ?? null;
    const levels = doc.levels ?? preview?.levels ?? null;
    const elevation = Number(doc.elevation ?? preview?.elevation ?? 0) || 0;
    const lightHeightFt = finiteOrNull(doc.flags?.[TACTICAL_TERRAIN_MODULE_ID]?.lightHeight)
      ?? finiteOrNull(preview?.heightFt)
      ?? (elevation + 8);
    const alpha = clamp(finiteOrNull(previewSrc?.data?.alpha ?? doc.config?.alpha ?? doc.alpha) ?? 0.5, 0.05, 1);
    const luminosity = finiteOrNull(previewSrc?.data?.luminosity ?? doc.config?.luminosity) ?? 0.5;
    const attenuation = clamp(finiteOrNull(previewSrc?.data?.attenuation ?? doc.config?.attenuation) ?? 0.5, 0, 1);
    const angle = clamp(finiteOrNull(previewSrc?.data?.angle ?? doc.config?.angle) ?? 360, 0, 360);
    const rotation = Number(preview?.rotation ?? doc.rotation ?? 0) || 0;
    const color = normalizeHexTint(previewSrc?.data?.color ?? doc.config?.color ?? "#ffe4a8", "#ffe4a8");

    // Reuse preview LOS shape only if its origin matches live dragged coordinates
    const hasAlignedShape = typeof previewSrc?.shape?.contains === "function"
      && Math.hypot((Number(previewSrc.x) || x) - x, (Number(previewSrc.y) || y) - y) < 2;
    const shape = hasAlignedShape ? previewSrc.shape : null;

    const key = existingKey ?? (origId ? `preview_${origId}` : `preview_${i}`);
    recordsByKey.set(key, {
      id: existingKey ?? key,
      kind: "point",
      x,
      y,
      radiusPx,
      brightPx,
      elevation,
      heightFt: lightHeightFt,
      alpha,
      luminosity,
      attenuation,
      angle,
      rotation,
      intensity: computeOpticalIntensity(alpha, luminosity),
      color,
      levelId,
      levels,
      shape,
      animated: isSourceAnimated(previewSrc ?? preview),
      isPreview: true
    });
    if (origId) docIdToKey.set(origId, key);
  }

  return Array.from(recordsByKey.values());
}

/**
 * Computes a world-space emitter origin aligned with `nyahr-linear-lights/scripts/geometry.js`.
 */
function computeLinearEmitterOrigin(originX, originY, rotationDeg, beam, gridSizePx, tokenWidthPx, tokenHeightPx) {
  const ox = Number(beam?.offsetX) || 0;
  const oy = Number(beam?.offsetY) || 0;
  if (ox === 0 && oy === 0) return { x: originX, y: originY };

  const mode = beam?.offsetMode ?? "local";
  if (mode === "world") {
    return {
      x: originX + ox * gridSizePx,
      y: originY + oy * gridSizePx
    };
  }

  const rad = (((Number(rotationDeg) || 0) % 360) + 360) % 360 * DEG_TO_RAD;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  const fx = -sin;
  const fy = cos;
  const rx = -cos;
  const ry = -sin;

  if (mode === "localPx") {
    return {
      x: originX + rx * ox + fx * oy,
      y: originY + ry * ox + fy * oy
    };
  }

  const tw = Math.max(1, Number(tokenWidthPx) || gridSizePx);
  const th = Math.max(1, Number(tokenHeightPx) || gridSizePx);
  return {
    x: originX + rx * (ox * tw) + fx * (oy * th),
    y: originY + ry * (ox * tw) + fy * (oy * th)
  };
}

/**
 * Computes a world-space segment from a `nyahr-linear-lights` beam config using Foundry's
 * clockwise-from-south (`0 deg = +Y`) facing convention, honoring `bindRotation`,
 * `offsetMode`/`offsetX`/`offsetY`, and wall clipping.
 */
function buildSegmentFromLinearBeam(
  originX, originY, rotationDeg, beam, gridSizePx, gridDistFt, fallbackId, levelId, elevation,
  {
    levels = null,
    defaultRangeFt = 0,
    tokenWidthPx = gridSizePx,
    tokenHeightPx = gridSizePx,
    walls = [],
    wallSpatialIndex = null,
    allowCrossLevel = false
  } = {}
) {
  if (!beam || beam.enabled === false) return null;
  const rawRange = finiteOrNull(beam.range);
  const rangeFt = rawRange !== null ? rawRange : defaultRangeFt;
  if (!Number.isFinite(rangeFt) || rangeFt <= 0) return null;

  const start = computeLinearEmitterOrigin(
    originX, originY, rotationDeg, beam, gridSizePx, tokenWidthPx, tokenHeightPx
  );
  const baseDeg = beam.bindRotation === false ? 0 : (Number(rotationDeg) || 0);
  const totalDeg = baseDeg + (Number(beam.angleOffset) || 0);
  const rad = totalDeg * DEG_TO_RAD;
  const fx = -Math.sin(rad);
  const fy = Math.cos(rad);
  const rawLenPx = (rangeFt / Math.max(0.1, gridDistFt)) * gridSizePx;

  const { lengthPx } = computeWallClippedLength(
    start.x, start.y, fx, fy, rawLenPx,
    {
      walls,
      wallSpatialIndex,
      tokenBottomFt: elevation,
      tokenTopFt: elevation + 6,
      tokenLevelId: levelId,
      allowCrossLevel
    }
  );

  return {
    id: fallbackId,
    kind: "linear",
    x1: start.x,
    y1: start.y,
    x2: start.x + fx * lengthPx,
    y2: start.y + fy * lengthPx,
    radiusPx: Math.max(gridSizePx * 2, lengthPx * 0.45),
    widthPx: Math.max(4, Number(beam.illuminationWidth ?? beam.width ?? 2.4) * (gridSizePx * 0.12)),
    intensity: clamp((Number(beam.intensity ?? 1) * Math.max(0.25, Number(beam.illumination ?? 0.5))), 0.1, 1.2),
    color: normalizeHexTint(beam.color ?? "#a8ffe0", "#a8ffe0"),
    elevation,
    heightFt: elevation + 6,
    levelId,
    levels,
    animated: (() => {
      const anim = String(beam.animation ?? "").trim().toLowerCase();
      return Boolean(anim && anim !== "none" && anim !== "solid" && anim !== "static");
    })()
  };
}

/**
 * Soft-reads linear light segments from `nyahr-linear-lights`.
 * Returns `[]` safely when the companion module is not installed or disabled.
 */
export function extractLinearLights(canvasRef, gameRef = globalThis.game, {
  activeLevelId = null,
  allowCrossLevel = false,
  isGM = false,
  explicitSegments = null,
  wallSpatialIndex = null
} = {}) {
  const out = [];
  const gridSizePx = normalizeGridSizePx(canvasRef);
  const gridDistFt = normalizeGridDistanceFt(canvasRef);
  const walls = Array.isArray(canvasRef?.walls?.placeables) ? canvasRef.walls.placeables : [];

  if (Array.isArray(explicitSegments)) {
    for (let i = 0; i < explicitSegments.length; i += 1) {
      const s = explicitSegments[i];
      if (!s) continue;
      if (!allowCrossLevel && activeLevelId && !matchesActiveLevel(s, activeLevelId)) continue;
      const x1 = Number(s.x1);
      const y1 = Number(s.y1);
      const x2 = Number(s.x2);
      const y2 = Number(s.y2);
      if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
      out.push({
        id: String(s.id ?? `lin_ext_${i}`),
        kind: "linear",
        x1, y1, x2, y2,
        radiusPx: Math.max(40, Number(s.radiusPx) || gridSizePx * 4),
        intensity: clamp(s.intensity ?? 0.75, 0.05, 1.5),
        color: normalizeHexTint(s.color ?? "#a8ffe0", "#a8ffe0"),
        elevation: Number(s.elevation ?? 0) || 0,
        heightFt: Number(s.heightFt ?? (Number(s.elevation ?? 0) + 6)) || 6,
        levelId: s.levelId ?? null,
        levels: s.levels ?? null,
        animated: Boolean(s.animated)
      });
    }
    return out;
  }

  const llMod = gameRef?.modules?.get?.(LINEAR_LIGHTS_MODULE_ID);
  if (!llMod?.active) return out;

  // Optional future direct API hook
  if (typeof llMod.api?.getActiveSegments === "function") {
    try {
      const segs = llMod.api.getActiveSegments();
      if (Array.isArray(segs) && segs.length > 0) {
        return extractLinearLights(canvasRef, gameRef, {
          activeLevelId, allowCrossLevel, isGM, explicitSegments: segs
        });
      }
    } catch (_err) {
      /* fallback to flag inspection */
    }
  }

  // Read AmbientLight linear beam flags
  const lights = iterateCollection(canvasRef?.lighting?.placeables ?? canvasRef?.scene?.lights);
  for (let i = 0; i < lights.length; i += 1) {
    const light = lights[i];
    const doc = light?.document ?? light;
    if (!doc) continue;
    if (!isGM && doc.hidden === true) continue;
    const ambientCfg = doc.flags?.[LINEAR_LIGHTS_MODULE_ID]?.ambientConfig;
    if (!ambientCfg?.enabled || ambientCfg.beam?.enabled === false) continue;

    if (!allowCrossLevel && activeLevelId) {
      if (!matchesActiveLevel(light, activeLevelId) || !matchesActiveLevel(doc, activeLevelId)) continue;
    }
    const levelId = resolveLevelId(light) ?? resolveLevelId(doc) ?? activeLevelId;
    const levels = doc.levels ?? light.levels ?? null;

    const ox = Number(doc.x ?? light.x);
    const oy = Number(doc.y ?? light.y);
    if (!Number.isFinite(ox) || !Number.isFinite(oy)) continue;
    const rot = Number(doc.rotation ?? light.rotation ?? 0) || 0;
    const elev = Number(doc.elevation ?? light.elevation ?? 0) || 0;
    const seg = buildSegmentFromLinearBeam(
      ox, oy, rot, ambientCfg.beam, gridSizePx, gridDistFt,
      `ll_amb_${doc.id ?? i}`, levelId, elev,
      { levels, defaultRangeFt: 120, walls, wallSpatialIndex, allowCrossLevel }
    );
    if (seg) out.push(seg);
  }

  // Read Token linear beam flags
  const tokens = iterateCollection(canvasRef?.tokens?.placeables ?? canvasRef?.scene?.tokens);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const doc = tok?.document ?? tok;
    if (!doc) continue;
    if (!isGM && (doc.hidden === true || tok.visible === false || tok.isVisible === false)) continue;
    const cfg = doc.flags?.[LINEAR_LIGHTS_MODULE_ID]?.config;
    if (!cfg?.enabled || !Array.isArray(cfg.beams) || cfg.beams.length === 0) continue;

    if (!allowCrossLevel && activeLevelId) {
      if (!matchesActiveLevel(tok, activeLevelId) || !matchesActiveLevel(doc, activeLevelId)) continue;
    }
    const levelId = resolveLevelId(tok) ?? resolveLevelId(doc) ?? activeLevelId;
    const levels = doc.levels ?? tok.levels ?? null;

    const w = (Number(doc.width ?? 1) || 1) * gridSizePx;
    const h = (Number(doc.height ?? 1) || 1) * gridSizePx;
    const ox = Number(tok.center?.x ?? (Number(doc.x ?? 0) + w * 0.5));
    const oy = Number(tok.center?.y ?? (Number(doc.y ?? 0) + h * 0.5));
    const rot = Number(doc.rotation ?? tok.rotation ?? 0) || 0;
    const elev = Number(doc.elevation ?? tok.elevation ?? 0) || 0;

    for (let j = 0; j < cfg.beams.length; j += 1) {
      const beam = cfg.beams[j];
      if (!beam?.enabled) continue;
      if (!isGM && doc.hidden === true && beam.showWhenTokenHidden !== true) continue;
      const seg = buildSegmentFromLinearBeam(
        ox, oy, rot, beam, gridSizePx, gridDistFt,
        `ll_tok_${doc.id ?? i}_${j}`, levelId, elev,
        { levels, tokenWidthPx: w, tokenHeightPx: h, walls, wallSpatialIndex, allowCrossLevel }
      );
      if (seg) out.push(seg);
    }
  }

  return out;
}

/**
 * Evaluates a point/linear light influence score and projection vector relative to a token.
 */
function evaluateLightInfluence(tokenX, tokenY, tokenElevFt, light) {
  let sx = 0;
  let sy = 0;
  let dist = Infinity;

  if (light.kind === "linear") {
    const closest = closestPointOnSegment(tokenX, tokenY, light.x1, light.y1, light.x2, light.y2);
    sx = closest.x;
    sy = closest.y;
    dist = closest.dist;
  } else {
    sx = light.x;
    sy = light.y;
    dist = Math.hypot(tokenX - sx, tokenY - sy);
    if (typeof light.shape?.contains === "function") {
      try {
        if (!light.shape.contains(tokenX, tokenY)) return null;
      } catch (_err) {
        /* ignore shape check error */
      }
    }
  }

  if (!Number.isFinite(dist) || dist >= light.radiusPx) return null;

  let dx = tokenX - sx;
  let dy = tokenY - sy;
  const len = Math.hypot(dx, dy);

  // Directional cone check (`angle < 360`) using Foundry clockwise-from-south convention
  let coneFactor = 1.0;
  const coneAngle = finiteOrNull(light.angle);
  if (light.kind === "point" && coneAngle !== null && coneAngle < 360 - EPS && len >= MIN_LIGHT_DIST_PX) {
    if (coneAngle <= 0) return null;
    const rotRad = (Number(light.rotation) || 0) * DEG_TO_RAD;
    const fx = -Math.sin(rotRad);
    const fy = Math.cos(rotRad);
    const ux = dx / len;
    const uy = dy / len;
    const cosDelta = ux * fx + uy * fy;
    const cosHalf = Math.cos((coneAngle * 0.5) * DEG_TO_RAD);
    if (cosDelta < cosHalf - EPS) return null;
    coneFactor = clamp((cosDelta - cosHalf) / Math.max(0.05, 1 - cosHalf), 0.28, 1.0);
  }

  const ratio = clamp(1 - dist / light.radiusPx, 0, 1);
  const inBrightZone = Boolean(light.brightPx > 0 && dist <= light.brightPx);
  const attenuation = clamp(light.attenuation ?? 0.5, 0, 1);
  // Smooth quadratic falloff weighted by intensity, cone feather, and bright-radius proximity
  const brightBonus = inBrightZone ? 1.28 : 1.0;
  const dz = Math.abs((Number(light.elevation ?? 0) || 0) - tokenElevFt);
  const elevAtten = dz > 0 ? 1 / (1 + dz * 0.035) : 1.0;
  const score = light.intensity * brightBonus * coneFactor * ratio * (0.45 + 0.55 * ratio) * elevAtten;
  if (score <= 0.015) return null;

  if (len < MIN_LIGHT_DIST_PX) {
    // Token directly beneath the light -> tiny near-zero drop shadow downward
    return {
      light,
      sx, sy,
      dist: len,
      dx: 0,
      dy: 1,
      score,
      ratio,
      inBrightZone: true,
      attenuation,
      overhead: true
    };
  }

  return {
    light,
    sx, sy,
    dist: len,
    dx: dx / len,
    dy: dy / len,
    score,
    ratio,
    inBrightZone,
    attenuation,
    overhead: false
  };
}

/**
 * Selects the Top-K strongest lights affecting a token (`k` clamped to 0..3).
 */
export function selectTopKLights(tokenState, pointLights = [], linearLights = [], k = 2, {
  activeLevelId = null,
  allowCrossLevel = false
} = {}) {
  const maxK = Math.max(0, Math.min(3, Math.floor(Number(k) || 0)));
  if (maxK === 0) return [];

  const tx = Number(tokenState.x);
  const ty = Number(tokenState.y);
  const tElev = Number(tokenState.elevation ?? 0) || 0;
  const tLevel = activeLevelId ?? tokenState.levelId ?? null;
  const candidates = [];

  const pushFromList = (list) => {
    for (let i = 0; i < list.length; i += 1) {
      const light = list[i];
      if (!light) continue;
      if (!allowCrossLevel && tLevel && !matchesActiveLevel(light, tLevel)) continue;
      const influence = evaluateLightInfluence(tx, ty, tElev, light);
      if (influence) candidates.push(influence);
    }
  };

  pushFromList(pointLights);
  pushFromList(linearLights);

  candidates.sort((a, b) => b.score - a.score || a.dist - b.dist);
  return candidates.length > maxK ? candidates.slice(0, maxK) : candidates;
}

const WALL_INDEX_CELL_SPAN_CAP = 4096;

function makeSpatialBucketKey(cx, cy) {
  if (cx >= -32768 && cx <= 32767 && cy >= -32768 && cy <= 32767) {
    return (cx + 32768) * 65536 + (cy + 32768);
  }
  return `${cx},${cy}`;
}

/**
 * Builds a coarse uniform-grid spatial index over light-blocking walls once per flush,
 * pre-filtering open doors (`door > 0 && ds === 1`), transparent glass (`light === 0`),
 * and off-level walls while caching each segment's AABB and vertical bounds.
 */
export function buildWallSpatialIndex(walls = [], {
  cellSizePx = 200,
  activeLevelId = null,
  allowCrossLevel = false
} = {}) {
  const safeCellSize = Math.max(32, Number(cellSizePx) || 200);
  const invCellSize = 1 / safeCellSize;
  const buckets = new Map();
  const segments = [];
  const overflowIndices = [];

  if (Array.isArray(walls)) {
    for (let i = 0; i < walls.length; i += 1) {
      const wall = walls[i];
      const doc = wall?.document ?? wall;
      if (!doc) continue;

      // Ignore open doors (door > 0 && ds === 1)
      if (Number(doc.door) > 0 && Number(doc.ds) === 1) continue;
      // Ignore transparent glass / non-light-blocking walls
      if (doc.light === 0) continue;
      if (!allowCrossLevel && activeLevelId && !matchesActiveLevel(wall, activeLevelId)) {
        continue;
      }

      const c = doc.c;
      if (!Array.isArray(c) || c.length < 4) continue;
      const x1 = Number(c[0]);
      const y1 = Number(c[1]);
      const x2 = Number(c[2]);
      const y2 = Number(c[3]);
      if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
        continue;
      }

      const minX = x1 < x2 ? x1 : x2;
      const maxX = x1 > x2 ? x1 : x2;
      const minY = y1 < y2 ? y1 : y2;
      const maxY = y1 > y2 ? y1 : y2;
      const bounds = getWallHeightBoundsSafe(doc);

      const segIdx = segments.length;
      segments.push({
        x1, y1, x2, y2,
        minX, maxX, minY, maxY,
        bottom: bounds.bottom,
        top: bounds.top,
        hasFiniteBounds: bounds.hasFiniteBounds,
        wall
      });

      const cx0 = Math.floor(minX * invCellSize);
      const cx1 = Math.floor(maxX * invCellSize);
      const cy0 = Math.floor(minY * invCellSize);
      const cy1 = Math.floor(maxY * invCellSize);
      const spanCells = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);

      if (spanCells > WALL_INDEX_CELL_SPAN_CAP) {
        overflowIndices.push(segIdx);
        continue;
      }

      for (let cy = cy0; cy <= cy1; cy += 1) {
        for (let cx = cx0; cx <= cx1; cx += 1) {
          const key = makeSpatialBucketKey(cx, cy);
          let bucket = buckets.get(key);
          if (!bucket) {
            bucket = [];
            buckets.set(key, bucket);
          }
          bucket.push(segIdx);
        }
      }
    }
  }

  return {
    cellSizePx: safeCellSize,
    invCellSize,
    activeLevelId,
    allowCrossLevel: Boolean(allowCrossLevel),
    buckets,
    segments,
    overflowIndices,
    totalWalls: Array.isArray(walls) ? walls.length : 0,
    indexedCount: segments.length,
    seenStamps: new Int32Array(segments.length),
    queryStamp: 0,
    lastQueryTestedCount: 0,
    totalTestedCount: 0
  };
}

/**
 * Truncates a cast shadow ray against walls on the same level, honoring
 * `nyahr-tactical-terrain` / `wall-height` wall top & bottom bounds.
 * Uses `wallSpatialIndex` when supplied (O(local bucket walls)) and falls back
 * to AABB-pre-culled direct scan of `walls[]` for 100% API compatibility.
 */
export function computeWallClippedLength(ox, oy, dx, dy, rawLengthPx, {
  walls = [],
  wallSpatialIndex = null,
  tokenBottomFt = 0,
  tokenTopFt = 5,
  tokenLevelId = null,
  allowCrossLevel = false
} = {}) {
  if (rawLengthPx <= 1) {
    return { lengthPx: rawLengthPx, clipped: false };
  }

  const ex = ox + dx * rawLengthPx;
  const ey = oy + dy * rawLengthPx;
  const rayMinX = ox < ex ? ox : ex;
  const rayMaxX = ox > ex ? ox : ex;
  const rayMinY = oy < ey ? oy : ey;
  const rayMaxY = oy > ey ? oy : ey;

  // Fast path: pre-built spatial grid index
  if (wallSpatialIndex && Array.isArray(wallSpatialIndex.segments)) {
    const segs = wallSpatialIndex.segments;
    if (segs.length === 0) {
      wallSpatialIndex.lastQueryTestedCount = 0;
      return { lengthPx: rawLengthPx, clipped: false };
    }

    let stamp = wallSpatialIndex.queryStamp + 1;
    if (stamp >= 0x7fffffff) {
      wallSpatialIndex.seenStamps.fill(0);
      stamp = 1;
    }
    wallSpatialIndex.queryStamp = stamp;
    const seen = wallSpatialIndex.seenStamps;
    const invCell = wallSpatialIndex.invCellSize;
    const buckets = wallSpatialIndex.buckets;
    const needLevelCheck = Boolean(
      !allowCrossLevel
      && tokenLevelId
      && (wallSpatialIndex.allowCrossLevel || wallSpatialIndex.activeLevelId !== tokenLevelId)
    );

    let bestT = rawLengthPx;
    let clipped = false;
    let testedCount = 0;

    const testSegment = (segIdx) => {
      if (seen[segIdx] === stamp) return;
      seen[segIdx] = stamp;
      testedCount += 1;

      const seg = segs[segIdx];
      if (seg.maxX < rayMinX || seg.minX > rayMaxX || seg.maxY < rayMinY || seg.minY > rayMaxY) {
        return;
      }
      if (needLevelCheck && !matchesActiveLevel(seg.wall, tokenLevelId)) {
        return;
      }
      if (seg.hasFiniteBounds) {
        if (seg.top <= tokenBottomFt || seg.bottom >= tokenTopFt) return;
      }
      const hitT = intersectRaySegment(ox, oy, dx, dy, seg.x1, seg.y1, seg.x2, seg.y2);
      if (hitT > 1 && hitT < bestT) {
        bestT = hitT;
        clipped = true;
      }
    };

    const cx0 = Math.floor(rayMinX * invCell);
    const cx1 = Math.floor(rayMaxX * invCell);
    const cy0 = Math.floor(rayMinY * invCell);
    const cy1 = Math.floor(rayMaxY * invCell);
    const spanCells = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);

    if (spanCells > WALL_INDEX_CELL_SPAN_CAP) {
      for (let i = 0; i < segs.length; i += 1) testSegment(i);
    } else {
      for (let cy = cy0; cy <= cy1; cy += 1) {
        for (let cx = cx0; cx <= cx1; cx += 1) {
          const bucket = buckets.get(makeSpatialBucketKey(cx, cy));
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b += 1) {
            testSegment(bucket[b]);
          }
        }
      }
      const overflow = wallSpatialIndex.overflowIndices;
      if (Array.isArray(overflow) && overflow.length > 0) {
        for (let o = 0; o < overflow.length; o += 1) {
          testSegment(overflow[o]);
        }
      }
    }

    wallSpatialIndex.lastQueryTestedCount = testedCount;
    wallSpatialIndex.totalTestedCount += testedCount;
    return { lengthPx: bestT, clipped };
  }

  // Fallback path: direct walls[] scan with fast ray AABB pre-cull
  if (!Array.isArray(walls) || walls.length === 0) {
    return { lengthPx: rawLengthPx, clipped: false };
  }

  let bestT = rawLengthPx;
  let clipped = false;

  for (let i = 0; i < walls.length; i += 1) {
    const wall = walls[i];
    const doc = wall?.document ?? wall;
    if (!doc) continue;

    // Ignore open doors (door > 0 && ds === 1)
    if (Number(doc.door) > 0 && Number(doc.ds) === 1) continue;
    // Ignore transparent glass / non-light-blocking walls
    if (doc.light === 0) continue;

    const c = doc.c;
    if (!Array.isArray(c) || c.length < 4) continue;
    const x1 = Number(c[0]);
    const y1 = Number(c[1]);
    const x2 = Number(c[2]);
    const y2 = Number(c[3]);
    const minX = x1 < x2 ? x1 : x2;
    const maxX = x1 > x2 ? x1 : x2;
    if (maxX < rayMinX || minX > rayMaxX) continue;
    const minY = y1 < y2 ? y1 : y2;
    const maxY = y1 > y2 ? y1 : y2;
    if (maxY < rayMinY || minY > rayMaxY) continue;

    if (!allowCrossLevel && tokenLevelId && !matchesActiveLevel(wall, tokenLevelId)) {
      continue;
    }

    const bounds = getWallHeightBoundsSafe(doc);
    if (bounds.hasFiniteBounds) {
      // Half-open elevation overlap check: wall must intersect the token's vertical span
      if (bounds.top <= tokenBottomFt || bounds.bottom >= tokenTopFt) continue;
    }

    const hitT = intersectRaySegment(ox, oy, dx, dy, x1, y1, x2, y2);
    if (hitT > 1 && hitT < bestT) {
      bestT = hitT;
      clipped = true;
    }
  }

  return { lengthPx: bestT, clipped };
}

/**
 * Computes global directional sunlight/moonlight shadow descriptor for a token.
 */
export function computeSunlightShadow(tokenState, rawSunlight, {
  gridSizePx = 100,
  gridDistFt = 5,
  maxShadowLengthGrid = 2.5,
  shadowOpacity = 0.52,
  softnessScale = 1.2,
  walls = [],
  wallSpatialIndex = null,
  activeLevelId = null,
  allowCrossLevel = false
} = {}) {
  const sun = normalizeSunlightConfig(rawSunlight, DEFAULT_SUNLIGHT_CONFIG);
  if (!sun.enabled || sun.intensity <= 0.01) return null;

  // Light comes FROM azimuthDeg (0 = North/-Y, 90 = East/+X, clockwise).
  // Shadow casts in the opposite direction.
  const azRad = sun.azimuthDeg * DEG_TO_RAD;
  const fromX = Math.sin(azRad);
  const fromY = -Math.cos(azRad);
  const dx = -fromX;
  const dy = -fromY;

  const elevRad = clamp(sun.elevationDeg, 5, 85) * DEG_TO_RAD;
  const tokenHeightFt = Math.max(1, Number(tokenState.heightFt) || 5);
  const pxPerFt = gridSizePx / Math.max(0.1, gridDistFt);
  const rawLenPx = (tokenHeightFt / Math.tan(elevRad)) * pxPerFt;
  const maxLenPx = Math.max(gridSizePx * 0.25, maxShadowLengthGrid * gridSizePx);
  const clampedLenPx = clamp(rawLenPx, gridSizePx * 0.12, maxLenPx);

  const tokenBottomFt = Number(tokenState.elevation ?? 0) || 0;
  const tokenTopFt = tokenBottomFt + tokenHeightFt;
  const { lengthPx, clipped } = computeWallClippedLength(
    tokenState.x, tokenState.y, dx, dy, clampedLenPx,
    { walls, wallSpatialIndex, tokenBottomFt, tokenTopFt, tokenLevelId: activeLevelId ?? tokenState.levelId ?? null, allowCrossLevel }
  );

  const baseWidthPx = Math.max(14, Number(tokenState.radiusPx || gridSizePx * 0.42) * 1.9);
  const softFactor = clamp(softnessScale, 0.5, 2.5);
  let stretch = Math.max(baseWidthPx * 0.85, lengthPx + baseWidthPx * 0.55);
  let offsetDist = lengthPx * 0.42;
  if (clipped) {
    stretch = Math.max(4, Math.min(stretch, lengthPx));
    offsetDist = Math.max(0, Math.min(offsetDist, lengthPx - stretch * 0.5));
  }

  return {
    tokenId: tokenState.id,
    sourceId: "sunlight",
    sourceType: "sunlight",
    x: tokenState.x + dx * offsetDist,
    y: tokenState.y + dy * offsetDist,
    dirX: dx,
    dirY: dy,
    rotation: Math.atan2(dy, dx),
    widthPx: stretch,
    heightPx: baseWidthPx * (0.85 + (1 - Math.sin(elevRad)) * 0.25 * softFactor),
    lengthPx,
    alpha: clamp(shadowOpacity * sun.intensity * (clipped ? 0.92 : 1.0), 0.02, 0.88),
    tint: hexTintToInt(sun.tint, BASE_SHADOW_TINT),
    inBrightZone: sun.intensity >= 0.55,
    softness: softFactor * (1.05 - Math.sin(elevRad) * 0.35),
    overhead: false,
    lightRatio: Math.sin(elevRad),
    score: sun.intensity,
    clampedByWall: clipped,
    animated: false
  };
}

/**
 * Computes all dynamic shadow descriptors for a single eligible token.
 */
export function solveTokenShadows(tokenState, context = {}) {
  const {
    pointLights = [],
    linearLights = [],
    sunlight = null,
    maxLights = 2,
    includeLinearLights = true,
    includeSunlight = true,
    gridSizePx = 100,
    gridDistFt = 5,
    maxShadowLengthGrid = 2.5,
    shadowOpacity = 0.52,
    softnessScale = 1.2,
    alphaMultiplier = 1.0,
    softnessMultiplier = 1.0,
    walls = [],
    wallSpatialIndex = null,
    activeLevelId = null,
    allowCrossLevel = false,
    timeSec = 0
  } = context;

  const shadows = [];
  const tokenHeightFt = Math.max(1, Number(tokenState.heightFt) || 5);
  const tokenBottomFt = Number(tokenState.elevation ?? 0) || 0;
  const tokenTopFt = tokenBottomFt + tokenHeightFt;
  const baseRadiusPx = Math.max(10, Number(tokenState.radiusPx) || gridSizePx * 0.42);
  const maxLenPx = Math.max(gridSizePx * 0.25, maxShadowLengthGrid * gridSizePx);
  const activeTimeSec = Number.isFinite(Number(timeSec)) && Number(timeSec) > 0 ? Number(timeSec) : 0;

  const activeLinear = includeLinearLights ? linearLights : [];
  const topLights = selectTopKLights(tokenState, pointLights, activeLinear, maxLights, {
    activeLevelId,
    allowCrossLevel
  });

  // Weight shadows inversely so multiple lights never crush into pure black
  let totalScore = 0;
  for (let i = 0; i < topLights.length; i += 1) totalScore += topLights[i].score;

  for (let i = 0; i < topLights.length; i += 1) {
    const inf = topLights[i];
    const light = inf.light;
    const share = totalScore > EPS ? clamp(inf.score / totalScore, 0.25, 1.0) : 1.0;

    // Optional organic multi-harmonic shimmer for animated lights when timeSec > 0
    let dirX = inf.dx;
    let dirY = inf.dy;
    let lenJitter = 1.0;
    let alphaJitter = 1.0;
    if (activeTimeSec > 0 && light.animated) {
      const phase = hashStringPhase(`${light.id}:${tokenState.id ?? ""}`);
      const w1 = Math.sin(activeTimeSec * 3.1 + phase);
      const w2 = Math.sin(activeTimeSec * 7.3 + phase * 1.7);
      const w3 = Math.cos(activeTimeSec * 12.1 + phase * 0.6);
      if (!inf.overhead) {
        const angleJitterRad = (w1 * 0.62 + w2 * 0.38) * (1.6 * DEG_TO_RAD);
        const ca = Math.cos(angleJitterRad);
        const sa = Math.sin(angleJitterRad);
        dirX = inf.dx * ca - inf.dy * sa;
        dirY = inf.dx * sa + inf.dy * ca;
      }
      lenJitter = 1 + (w2 * 0.58 + w3 * 0.42) * 0.055;
      alphaJitter = 1 + (w1 * 0.5 + w3 * 0.5) * 0.06;
    }

    let rawLenPx = baseRadiusPx * 0.45;
    if (!inf.overhead) {
      const heightDiffFt = Math.max(1.5, (Number(light.heightFt ?? (tokenBottomFt + 8)) - tokenBottomFt));
      const distFt = Math.max(1, (inf.dist / Math.max(1, gridSizePx)) * gridDistFt);
      // Perspective projection ratio truncated smoothly to prevent infinite shadow lengths
      const projectedPx = (tokenHeightFt * (distFt / heightDiffFt)) * (gridSizePx / Math.max(0.1, gridDistFt));
      rawLenPx = clamp(projectedPx * lenJitter, baseRadiusPx * 0.35, maxLenPx);
    }

    const { lengthPx, clipped } = computeWallClippedLength(
      tokenState.x, tokenState.y, dirX, dirY, rawLenPx,
      { walls, wallSpatialIndex, tokenBottomFt, tokenTopFt, tokenLevelId: activeLevelId ?? tokenState.levelId ?? null, allowCrossLevel }
    );

    const baseSoft = clamp(softnessScale * softnessMultiplier, 0.5, 2.5);
    const brightSoftMult = inf.inBrightZone ? 0.78 : 1.18;
    const attenSoftMult = 0.85 + clamp(inf.attenuation ?? 0.5, 0, 1) * 0.3;
    const soft = clamp(baseSoft * brightSoftMult * attenSoftMult, 0.45, 2.6);

    let stretch = inf.overhead
      ? baseRadiusPx * 2.15
      : Math.max(baseRadiusPx * 1.85, lengthPx + baseRadiusPx * 1.15);
    const thickness = inf.overhead
      ? baseRadiusPx * 2.05
      : baseRadiusPx * (1.55 + (1 - inf.ratio) * 0.38 * soft);
    let offsetDist = inf.overhead ? gridSizePx * 0.04 : lengthPx * 0.45;
    if (clipped && !inf.overhead) {
      stretch = Math.max(4, Math.min(stretch, lengthPx));
      offsetDist = Math.max(0, Math.min(offsetDist, lengthPx - stretch * 0.5));
    }

    const brightAlphaMult = inf.inBrightZone ? 1.12 : 0.92;
    const alpha = clamp(
      shadowOpacity * alphaMultiplier * brightAlphaMult * alphaJitter
        * (0.45 + 0.55 * share) * (0.55 + 0.45 * inf.ratio),
      0.02,
      0.86
    );

    shadows.push({
      tokenId: tokenState.id,
      sourceId: light.id,
      sourceType: light.kind,
      x: tokenState.x + dirX * offsetDist,
      y: tokenState.y + dirY * offsetDist,
      dirX,
      dirY,
      rotation: Math.atan2(dirY, dirX),
      widthPx: stretch,
      heightPx: thickness,
      lengthPx,
      alpha,
      tint: blendShadowTint(light.color, 0.36),
      inBrightZone: Boolean(inf.inBrightZone),
      softness: soft,
      overhead: Boolean(inf.overhead),
      lightRatio: inf.ratio,
      score: inf.score,
      clampedByWall: clipped,
      animated: Boolean(light.animated)
    });
  }

  if (includeSunlight && sunlight) {
    const localDominance = Math.max(0, totalScore);
    const sunScale = clamp(1 - localDominance * 0.52, 0.30, 1.0);
    const sunShadow = computeSunlightShadow(tokenState, sunlight, {
      gridSizePx,
      gridDistFt,
      maxShadowLengthGrid,
      shadowOpacity: shadowOpacity * alphaMultiplier * sunScale,
      softnessScale: softnessScale * softnessMultiplier,
      walls,
      wallSpatialIndex,
      activeLevelId,
      allowCrossLevel
    });
    if (sunShadow) shadows.push(sunShadow);
  }

  return shadows;
}

/**
 * Expands logical shadow descriptors into multi-particle sprites:
 * 1. Grounded Contact AO sprite beneath the token foot (nudged 0.08 * radiusPx away from primary light).
 * 2. Nonlinear slice distribution along each cast vector with crisp mid-body umbra (`u <= 0.55`),
 *    gentle mid-penumbra spread with tapered tip (`u > 0.82`), Porter-Duff overlap alpha
 *    normalization, and strict wall-clipping zero-overflow (`distAlong + widthPx * 0.5 <= lengthPx + 0.01`).
 */
export function expandShadowsToParticles(tokenState, descriptors = [], options = {}) {
  if (!tokenState || !Array.isArray(descriptors) || descriptors.length === 0) return [];

  const {
    slicesPerSource = 16,
    particleDensity = 1.0,
    contactShadow = true,
    softnessScale = 1.2
  } = options;

  const tx = Number(tokenState.x) || 0;
  const ty = Number(tokenState.y) || 0;
  const radiusPx = Math.max(10, Number(tokenState.radiusPx) || 42);
  const density = clamp(particleDensity, 0.5, 1.5);
  const sliceCount = clamp(Math.round((Number(slicesPerSource) || 16) * density), 3, 32);
  const particles = [];

  // 1. Contact AO grounding sprite under the token foot
  if (contactShadow !== false) {
    let primary = descriptors[0];
    for (let i = 1; i < descriptors.length; i += 1) {
      if ((descriptors[i]?.alpha ?? 0) > (primary?.alpha ?? 0)) {
        primary = descriptors[i];
      }
    }
    const pRot = Number(primary?.rotation) || 0;
    const pDirX = Number.isFinite(primary?.dirX) ? primary.dirX : Math.cos(pRot);
    const pDirY = Number.isFinite(primary?.dirY) ? primary.dirY : Math.sin(pRot);
    let aoOffset = radiusPx * 0.08;
    let aoWidth = radiusPx * 2.02;
    const aoHeight = radiusPx * 1.94;

    if (primary?.clampedByWall) {
      const maxLen = Math.max(2, Number(primary.lengthPx) || radiusPx);
      if (aoOffset + aoWidth * 0.5 > maxLen) {
        aoWidth = Math.max(2, Math.min(aoWidth, maxLen * 1.8));
        aoOffset = Math.max(0, Math.min(aoOffset, maxLen - aoWidth * 0.5));
      }
    }

    particles.push({
      tokenId: primary?.tokenId ?? tokenState.id,
      sourceId: primary?.sourceId ?? "contact-ao",
      sourceType: primary?.sourceType ?? "point",
      role: "contact-ao",
      sliceIndex: -1,
      sliceCount,
      u: 0,
      distAlong: aoOffset,
      x: tx + pDirX * aoOffset,
      y: ty + pDirY * aoOffset,
      rotation: pRot,
      widthPx: aoWidth,
      heightPx: aoHeight,
      alpha: clamp((Number(primary?.alpha) || 0.4) * 0.72 + 0.08, 0.12, 0.56),
      tint: primary?.tint ?? BASE_SHADOW_TINT,
      clampedByWall: Boolean(primary?.clampedByWall),
      animated: Boolean(primary?.animated)
    });
  }

  // 2. Multi-particle umbra + penumbra slices for every logical shadow
  for (let i = 0; i < descriptors.length; i += 1) {
    const desc = descriptors[i];
    if (!desc) continue;

    const rot = Number(desc.rotation) || 0;
    const dx = Number.isFinite(desc.dirX) ? desc.dirX : Math.cos(rot);
    const dy = Number.isFinite(desc.dirY) ? desc.dirY : Math.sin(rot);
    const lenPx = Math.max(4, Number(desc.lengthPx) || radiusPx * 0.8);
    const isOverhead = Boolean(desc.overhead);
    const inBright = Boolean(desc.inBrightZone);
    const effSoft = clamp(desc.softness ?? softnessScale, 0.45, 2.6);
    const penumbraGrow = (inBright ? 0.24 : 0.52) * clamp(effSoft * 0.85, 0.5, 2.0);
    const baseH = radiusPx * (inBright ? 1.62 : 1.76);
    const travelSpan = isOverhead ? Math.min(lenPx, radiusPx * 0.35) : lenPx;
    const avgStep = travelSpan / sliceCount;

    for (let k = 0; k < sliceCount; k += 1) {
      const tNorm = (k + 0.5) / sliceCount;
      const u = Math.pow(tNorm, 1.15);
      const localStep = Math.max(1, avgStep * 1.15 * Math.pow(tNorm, 0.15));

      const role = u <= 0.55 ? "umbra" : "penumbra";
      let sliceW = Math.max(localStep * 2.85, radiusPx * (0.72 + 0.24 * u));
      const tipTaper = u > 0.82 ? (1 - 0.22 * ((u - 0.82) / 0.18)) : 1.0;
      const sliceH = baseH
        * (0.86 + 0.14 * Math.min(1, u / 0.55) + penumbraGrow * 0.55 * Math.pow(u, 1.05))
        * tipTaper;

      let distAlong;
      let effStep = localStep;
      if (desc.clampedByWall) {
        sliceW = Math.min(sliceW, Math.max(1, lenPx * 0.85));
        if (sliceW * 0.5 > lenPx) sliceW = lenPx * 2;
        const maxDist = Math.max(0, lenPx - sliceW * 0.5);
        distAlong = Math.min(u * maxDist, maxDist);
        effStep = Math.max(1, (Math.max(1, maxDist) / sliceCount) * 1.15 * Math.pow(tNorm, 0.15));
      } else {
        distAlong = isOverhead ? u * travelSpan : u * Math.max(0, travelSpan - sliceW * 0.25);
      }

      // Crisp mid-body contour + silky tail fade with Porter-Duff overlap normalization
      const fade = u <= 0.55
        ? (1.0 - 0.26 * (u / 0.55))
        : (0.74 * Math.pow(Math.max(0, 1 - (u - 0.55) / 0.45), 1.55));
      const umbraBoost = u <= 0.55 && inBright ? 1.12 : 1.0;
      const targetAlpha = clamp((Number(desc.alpha) || 0.4) * fade * umbraBoost, 0.01, 0.86);
      const overlap = clamp((sliceW * 0.56) / effStep, 1.0, sliceCount);
      const particleAlpha = clamp(1 - Math.pow(1 - targetAlpha, 1 / overlap), 0.008, 0.72);

      particles.push({
        tokenId: desc.tokenId ?? tokenState.id,
        sourceId: desc.sourceId,
        sourceType: desc.sourceType,
        role,
        sliceIndex: k,
        sliceCount,
        u,
        distAlong,
        x: tx + dx * distAlong,
        y: ty + dy * distAlong,
        rotation: rot,
        widthPx: sliceW,
        heightPx: sliceH,
        alpha: particleAlpha,
        tint: desc.tint ?? BASE_SHADOW_TINT,
        clampedByWall: Boolean(desc.clampedByWall),
        animated: Boolean(desc.animated)
      });
    }
  }

  return particles;
}
