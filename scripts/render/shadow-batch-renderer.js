/**
 * NYAHR Dynamic Shadows — Single ParticleContainer HD Multi-Particle Batch Renderer
 *
 * Hard performance invariants:
 * 1. ZERO extra WebGL contexts (`webglContexts: 0`).
 * 2. All dynamic shadows share ONE `PIXI.ParticleContainer` (1 DrawCall total) and
 *    ONE procedurally generated 128x128 sharp-core C2-penumbra sprite texture (0 external loads).
 * 3. Mounted on `canvas.primary` strictly BELOW tokens (never covering Token sprites or UI).
 * 4. Event-driven dirty recompute with STRICT 0.00 ms idle:
 *    - `low`/`medium` tiers never attach a persistent Ticker.
 *    - `high` tier attaches a Ticker ONLY when animated lights are active on the canvas,
 *      and detaches immediately once static.
 * 5. Full cleanup on `canvasTearDown`.
 */

import {
  QUALITY_PRESETS,
  SHADOW_TEXTURE_SIZE,
  clamp,
  normalizeQualityTier
} from "../constants.js";
import {
  evaluateTokenEligibility,
  isVehicleSelfShadowModuleEnabled,
  resolveLevelId
} from "../engine/token-filter.js";
import {
  buildWallSpatialIndex,
  expandShadowsToParticles,
  extractLinearLights,
  extractPointLights,
  getTokenHeightFt,
  solveTokenShadows
} from "../engine/light-solver.js";

/**
 * Generates pure RGBA Uint8Array pixels for a procedural 128x128 sharp-core C2-penumbra
 * shadow kernel (with optional retro mosaic banding when `pixelBias > 0.05`).
 * White RGB with shaped alpha allows per-sprite GPU tinting inside ParticleContainer.
 */
export function createMosaicShadowTextureData(size = SHADOW_TEXTURE_SIZE, pixelBias = 0) {
  const dim = Math.max(4, Math.min(256, Math.floor(Number(size) || SHADOW_TEXTURE_SIZE)));
  const data = new Uint8Array(dim * dim * 4);
  const half = (dim - 1) * 0.5;
  const rx = half * 0.96;
  const ry = half * 0.92;
  const bias = clamp(pixelBias, 0, 1);

  for (let y = 0; y < dim; y += 1) {
    for (let x = 0; x < dim; x += 1) {
      const nx = (x - half) / Math.max(1, rx);
      const ny = (y - half) / Math.max(1, ry);
      const ax = Math.abs(nx);
      const ay = Math.abs(ny);
      const d = Math.hypot(nx, ny);
      const idx = (y * dim + x) * 4;

      let alpha = 0;
      if (d < 1.0) {
        // Anisotropic raised-cosine kernel (Partition of Unity along cast X -> 0 ripple,
        // crisp lateral plateau ay <= 0.58 along Y -> razor-clean edges, radial cap d > 0.72).
        const longW = ax >= 1 ? 0 : 0.5 * (1 + Math.cos(Math.PI * ax));
        const latCore = 0.58;
        const latW = ay <= latCore
          ? 1.0
          : (ay >= 1 ? 0 : 0.5 * (1 + Math.cos(Math.PI * (ay - latCore) / (1 - latCore))));
        const radialCap = d <= 0.72
          ? 1.0
          : 0.5 * (1 + Math.cos(Math.PI * (d - 0.72) / 0.28));
        const smooth = longW * latW * radialCap;

        if (bias <= 0.05) {
          alpha = smooth;
        } else {
          const bands = Math.max(4, Math.round(9 - bias * 4));
          const quantized = Math.round(smooth * bands) / bands;
          alpha = smooth * (1 - bias * 0.5) + quantized * (bias * 0.5);
        }
      }

      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = Math.round(clamp(alpha, 0, 1) * 255);
    }
  }

  return { width: dim, height: dim, data };
}

/**
 * Builds a cached PIXI Texture from the procedural 128x128 RGBA buffer.
 * Uses LINEAR filtering by default and switches to NEAREST only for retro bias >= 0.5.
 */
export function buildPixiMosaicTexture(pixiRef, size = SHADOW_TEXTURE_SIZE, pixelBias = 0) {
  const buf = createMosaicShadowTextureData(size, pixelBias);
  if (!pixiRef) return { ...buf, destroyed: false, destroy() { this.destroyed = true; } };

  const applyScaleAndWrap = (baseTex) => {
    if (!baseTex) return;
    if (pixelBias >= 0.5) {
      if (pixiRef.SCALE_MODES?.NEAREST !== undefined) {
        baseTex.scaleMode = pixiRef.SCALE_MODES.NEAREST;
      }
    } else if (pixiRef.SCALE_MODES?.LINEAR !== undefined) {
      baseTex.scaleMode = pixiRef.SCALE_MODES.LINEAR;
    }
    if (pixiRef.WRAP_MODES?.CLAMP !== undefined) {
      baseTex.wrapMode = pixiRef.WRAP_MODES.CLAMP;
    }
  };

  // PIXI v7 path (`fromBuffer` is synchronous and uses 0 extra WebGL contexts)
  if (typeof pixiRef.Texture?.fromBuffer === "function") {
    const tex = pixiRef.Texture.fromBuffer(buf.data, buf.width, buf.height);
    applyScaleAndWrap(tex?.baseTexture);
    return tex;
  }

  // Fallback for mocked PIXI environments or PIXI v8
  if (typeof pixiRef.BaseTexture?.fromBuffer === "function" && typeof pixiRef.Texture === "function") {
    const base = pixiRef.BaseTexture.fromBuffer(buf.data, buf.width, buf.height);
    applyScaleAndWrap(base);
    return new pixiRef.Texture(base);
  }

  return { ...buf, destroyed: false, destroy() { this.destroyed = true; } };
}

function resolveGridInfo(canvasRef) {
  const scene = canvasRef?.scene;
  const gridSizePx = Number(canvasRef?.grid?.size ?? scene?.grid?.size ?? canvasRef?.dimensions?.size ?? 100) || 100;
  const gridDistFt = Number(canvasRef?.grid?.distance ?? scene?.grid?.distance ?? canvasRef?.dimensions?.distance ?? 5) || 5;
  return {
    gridSizePx: Math.max(10, gridSizePx),
    gridDistFt: Math.max(0.5, gridDistFt)
  };
}

function resolveActiveLevelId(canvasRef) {
  return resolveLevelId(canvasRef?.level)
    ?? resolveLevelId(canvasRef?.scene?.activeLevel)
    ?? resolveLevelId(canvasRef)
    ?? null;
}

function resolveActiveLevelBaseElevation(canvasRef) {
  const level = canvasRef?.level ?? canvasRef?.scene?.activeLevel ?? null;
  const raw = level?.elevation?.bottom ?? level?.elevation ?? 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function extractTokenState(token, gridSizePx, activeLevelId = null, gameRef = globalThis.game) {
  const doc = token?.document ?? token;
  const wCells = Math.max(0.5, Number(doc?.width ?? token?.width ?? 1) || 1);
  const hCells = Math.max(0.5, Number(doc?.height ?? token?.height ?? 1) || 1);
  const widthPx = wCells * gridSizePx;
  const heightPx = hCells * gridSizePx;
  const cx = Number(token?.center?.x ?? (Number(doc?.x ?? token?.x ?? 0) + widthPx * 0.5));
  const cy = Number(token?.center?.y ?? (Number(doc?.y ?? token?.y ?? 0) + heightPx * 0.5));
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;

  return {
    id: String(doc?.id ?? token?.id ?? ""),
    x: cx,
    y: cy,
    widthPx,
    heightPx,
    radiusPx: Math.min(widthPx, heightPx) * 0.42,
    elevation: Number(doc?.elevation ?? token?.elevation ?? 0) || 0,
    heightFt: getTokenHeightFt(token, 5, gameRef),
    levelId: activeLevelId ?? resolveLevelId(token) ?? resolveLevelId(doc) ?? null
  };
}

const DEFAULT_FLUSH_SETTINGS = Object.freeze({
  enabled: true,
  qualityTier: "medium",
  shadowOpacity: 0.52,
  skipSelfShadowedVehicles: true,
  enablePointLights: true,
  enableLinearLights: true,
  enableSunlight: true,
  maxShadowLengthGrid: 2.5,
  softnessScale: 1.2,
  shadowParticleDensity: 1.0,
  mosaicPixelBias: 0,
  allowElevatedCrossLevel: false
});

/**
 * Resolve `PrimaryCanvasGroup.SORT_LAYERS.TOKENS` without triggering Foundry v14
 * deprecation warnings on the legacy global `PrimaryCanvasGroup` getter.
 */
function resolvePrimaryTokensSortLayer(canvasRef) {
  const v14Cls = globalThis.foundry?.canvas?.groups?.PrimaryCanvasGroup;
  if (typeof v14Cls?.SORT_LAYERS?.TOKENS === "number") {
    return v14Cls.SORT_LAYERS.TOKENS;
  }
  const ctorLayer = canvasRef?.primary?.constructor?.SORT_LAYERS?.TOKENS;
  if (typeof ctorLayer === "number") {
    return ctorLayer;
  }
  const legacyCls = globalThis.PrimaryCanvasGroup;
  if (typeof legacyCls?.SORT_LAYERS?.TOKENS === "number") {
    return legacyCls.SORT_LAYERS.TOKENS;
  }
  return 700;
}

export class ShadowBatchRenderer {
  constructor({
    pixiRef = null,
    getCanvas = null,
    getGame = null,
    getSettings = null,
    getSunlight = null,
    minFlushIntervalMs = 33
  } = {}) {
    this.pixiRef = pixiRef;
    this.getCanvas = getCanvas ?? (() => globalThis.canvas);
    this.getGame = getGame ?? (() => globalThis.game);
    this.getSettings = typeof getSettings === "function" ? getSettings : null;
    this.getSunlight = typeof getSunlight === "function" ? getSunlight : null;

    this.container = null;
    this.texture = null;
    this.textureBias = null;
    this.spritePool = [];
    this.activeSprites = 0;

    this.dirty = true;
    this.flushScheduled = false;
    this.rafHandle = null;
    this.throttleTimer = null;
    this.lifecycleGeneration = 0;
    this.minFlushIntervalMs = Math.max(0, Number(minFlushIntervalMs ?? 33) || 0);
    this.lastFlushMs = 0;
    this.tickerAttached = false;
    this.tickerFn = null;
    this.hasAnimatedSources = false;
    this.lastDynamicUpdateMs = 0;
    this.dynamicIntervalMs = 100; // ~10 Hz smooth organic shimmer cap when animated lights are active
    this.lastFlushParams = null;

    this.stats = {
      drawCalls: 0,
      activeShadows: 0,
      activeParticles: 0,
      activeTickers: 0,
      webglContexts: 0,
      textureSize: SHADOW_TEXTURE_SIZE,
      poolSize: 0,
      skippedVehicles: 0,
      skippedHidden: 0,
      skippedAuxiliary: 0,
      skippedWrongLevel: 0,
      recomputeCount: 0,
      lastReason: "init",
      maxCapacity: 2560,
      containerCount: 0
    };
  }

  _getPixi() {
    return this.pixiRef ?? globalThis.PIXI ?? null;
  }

  _ensureTexture(pixelBias) {
    const roundedBias = Math.round(clamp(pixelBias, 0, 1) * 20) / 20;
    if (this.texture && !this.texture.destroyed && this.textureBias === roundedBias) {
      return this.texture;
    }
    if (this.texture && typeof this.texture.destroy === "function") {
      try {
        this.texture.destroy(true);
      } catch (_err) {
        /* ignore double destroy */
      }
    }
    this.texture = buildPixiMosaicTexture(this._getPixi(), SHADOW_TEXTURE_SIZE, roundedBias);
    this.textureBias = roundedBias;
    for (let i = 0; i < this.spritePool.length; i += 1) {
      this.spritePool[i].texture = this.texture;
    }
    return this.texture;
  }

  /**
   * Ensures exactly ONE `PIXI.ParticleContainer` mounted on `canvas.primary`
   * strictly above tiles/drawings and below vehicle shadows & tokens.
   * Rebuilds safely and re-binds pooled sprites when upgrading capacity.
   */
  _ensureContainer(canvasRef, maxCapacity, baseElevation = 0) {
    const pixi = this._getPixi();
    const primary = canvasRef?.primary;
    if (!pixi || !primary || typeof primary.addChildAt !== "function" && typeof primary.addChild !== "function") {
      return false;
    }

    const cap = Math.max(64, Math.min(4096, Number(maxCapacity) || 2560));
    const sortLayer = resolvePrimaryTokensSortLayer(canvasRef) - 25;

    if (this.container && !this.container.destroyed) {
      if (cap <= this.stats.maxCapacity) {
        const elevChanged = this.container.elevation !== baseElevation;
        this.container.sortLayer = sortLayer;
        this.container.sort = -500;
        this.container.elevation = baseElevation;
        if (this.container.parent !== primary) {
          this._mountBelowTokens(primary);
        } else if (elevChanged && "sortDirty" in primary) {
          primary.sortDirty = true;
        }
        return true;
      }

      // Capacity upgrade (e.g. low -> high): migrate pooled sprites cleanly
      const oldContainer = this.container;
      const oldParent = oldContainer.parent;
      for (let i = 0; i < this.spritePool.length; i += 1) {
        const sp = this.spritePool[i];
        if (typeof oldContainer.removeChild === "function") {
          try {
            oldContainer.removeChild(sp);
          } catch (_err) {
            /* ignore */
          }
        }
        if (sp) sp.parent = null;
      }
      if (oldParent && typeof oldParent.removeChild === "function") {
        try {
          oldParent.removeChild(oldContainer);
        } catch (_err) {
          /* ignore */
        }
      }
      if (typeof oldContainer.destroy === "function") {
        try {
          oldContainer.destroy({ children: false, texture: false, baseTexture: false });
        } catch (_err) {
          /* ignore */
        }
      }
      this.container = null;
    }

    const ParticleContainerCtor = pixi.ParticleContainer ?? pixi.Container;
    if (!ParticleContainerCtor) return false;

    const container = pixi.ParticleContainer
      ? new pixi.ParticleContainer(cap, {
          vertices: true,
          scale: true,
          position: true,
          rotation: true,
          uvs: false,
          alpha: true,
          tint: true
        })
      : new pixi.Container();

    container.name = "nyahr-dynamic-shadows-batch";
    container.autoResize = true;
    container.eventMode = "none";
    container.interactive = false;
    container.interactiveChildren = false;
    container.sortableChildren = false;
    container.sortLayer = sortLayer;
    container.sort = -500;
    container.elevation = baseElevation;
    container.zIndex = -100;

    for (let i = 0; i < this.spritePool.length; i += 1) {
      if (typeof container.addChild === "function") {
        container.addChild(this.spritePool[i]);
      }
    }

    this.container = container;
    this.stats.maxCapacity = cap;
    this.stats.containerCount = 1;
    this._mountBelowTokens(primary);
    return true;
  }

  /**
   * Inserts the single batch container strictly beneath Token sprites in `canvas.primary`.
   */
  _mountBelowTokens(primary) {
    if (!this.container || !primary) return;

    const children = Array.isArray(primary.children) ? primary.children : [];
    const tokenChild = primary.tokens ?? null;
    let insertIdx = 0;

    if (tokenChild) {
      const tokenIdx = children.indexOf(tokenChild);
      if (tokenIdx >= 0) insertIdx = tokenIdx;
    } else if (children.length > 0) {
      // Keep above background map plane (index 0) when present, below token objects
      insertIdx = Math.min(1, children.length);
    }

    if (typeof primary.addChildAt === "function") {
      try {
        primary.addChildAt(this.container, insertIdx);
        if ("sortDirty" in primary) primary.sortDirty = true;
        return;
      } catch (_err) {
        /* fallback to addChild */
      }
    }
    if (typeof primary.addChild === "function") {
      primary.addChild(this.container);
      if ("sortDirty" in primary) primary.sortDirty = true;
    }
  }

  _acquireSprite(index, pixi, texture) {
    if (index < this.spritePool.length) {
      return this.spritePool[index];
    }
    const SpriteCtor = pixi.Sprite;
    if (!SpriteCtor) return null;
    const sprite = new SpriteCtor(texture);
    if (sprite.anchor && typeof sprite.anchor.set === "function") {
      sprite.anchor.set(0.5, 0.5);
    } else {
      sprite.anchor = { x: 0.5, y: 0.5 };
    }
    sprite.visible = false;
    sprite.alpha = 0;
    if (sprite.scale && typeof sprite.scale.set === "function") {
      sprite.scale.set(0, 0);
    } else if (sprite.scale && typeof sprite.scale === "object") {
      sprite.scale.x = 0;
      sprite.scale.y = 0;
    } else {
      sprite.scale = { x: 0, y: 0 };
    }
    this.spritePool.push(sprite);
    if (this.container && typeof this.container.addChild === "function") {
      this.container.addChild(sprite);
    }
    return sprite;
  }

  _hideUnusedSprites(fromIndex) {
    for (let i = fromIndex; i < this.spritePool.length; i += 1) {
      const sp = this.spritePool[i];
      if (!sp) continue;
      if (sp.visible) sp.visible = false;
      if (sp.alpha !== 0) sp.alpha = 0;
      if (sp.scale) {
        if (typeof sp.scale.set === "function") {
          if (sp.scale.x !== 0 || sp.scale.y !== 0) sp.scale.set(0, 0);
        } else {
          sp.scale.x = 0;
          sp.scale.y = 0;
        }
      }
    }
  }

  _syncTicker(canvasRef, shouldAttach) {
    const ticker = canvasRef?.app?.ticker;
    if (!shouldAttach) {
      this._detachTicker(canvasRef);
      return;
    }
    if (this.tickerAttached) return;
    if (!ticker || typeof ticker.add !== "function") return;

    this.tickerFn = () => {
      const now = Date.now();
      if (now - this.lastDynamicUpdateMs < this.dynamicIntervalMs) return;
      this.lastDynamicUpdateMs = now;
      this.markDirty("dynamic-ticker");
      this.flushNow({ timeSec: now * 0.001 });
    };
    ticker.add(this.tickerFn);
    this.tickerAttached = true;
    this.stats.activeTickers = 1;
  }

  _detachTicker(canvasRef = null) {
    if (!this.tickerAttached) {
      this.stats.activeTickers = 0;
      return;
    }
    const c = canvasRef ?? this.getCanvas?.();
    const ticker = c?.app?.ticker;
    if (ticker && this.tickerFn && typeof ticker.remove === "function") {
      try {
        ticker.remove(this.tickerFn);
      } catch (_err) {
        /* ignore */
      }
    }
    this.tickerFn = null;
    this.tickerAttached = false;
    this.stats.activeTickers = 0;
  }

  _cancelPendingFlush() {
    if (this.rafHandle !== null) {
      if (typeof globalThis.cancelAnimationFrame === "function") {
        try {
          globalThis.cancelAnimationFrame(this.rafHandle);
        } catch (_err) {
          /* ignore */
        }
      }
      this.rafHandle = null;
    }
    if (this.throttleTimer !== null) {
      try {
        clearTimeout(this.throttleTimer);
      } catch (_err) {
        /* ignore */
      }
      this.throttleTimer = null;
    }
    this.flushScheduled = false;
  }

  markDirty(reason = "manual") {
    this.dirty = true;
    this.stats.lastReason = reason;
  }

  scheduleFlush(reason = "event") {
    this.markDirty(reason);
    if (this.flushScheduled) return;
    this.flushScheduled = true;

    const gen = this.lifecycleGeneration;
    const run = () => {
      this.rafHandle = null;
      this.throttleTimer = null;
      this.flushScheduled = false;
      if (gen !== this.lifecycleGeneration) return;
      if (this.dirty) this.flushNow();
    };

    const scheduleFrame = () => {
      if (gen !== this.lifecycleGeneration) {
        this.flushScheduled = false;
        return;
      }
      if (typeof globalThis.requestAnimationFrame === "function") {
        this.rafHandle = globalThis.requestAnimationFrame(run);
      } else if (typeof queueMicrotask === "function") {
        queueMicrotask(run);
      } else {
        run();
      }
    };

    const elapsed = this.lastFlushMs > 0 ? Date.now() - this.lastFlushMs : Infinity;
    if (this.minFlushIntervalMs > 0 && elapsed < this.minFlushIntervalMs) {
      const waitMs = Math.max(1, this.minFlushIntervalMs - elapsed);
      const timer = setTimeout(() => {
        this.throttleTimer = null;
        if (gen !== this.lifecycleGeneration || !this.dirty) {
          this.flushScheduled = false;
          return;
        }
        scheduleFrame();
      }, waitMs);
      if (typeof timer?.unref === "function") timer.unref();
      this.throttleTimer = timer;
      return;
    }

    scheduleFrame();
  }

  /**
   * Executes a single event-driven shadow recomputation & batch buffer update.
   */
  flushNow(params = {}) {
    this._cancelPendingFlush();
    this.dirty = false;
    this.lastFlushMs = Date.now();
    this.stats.recomputeCount += 1;

    const canvasRef = this.getCanvas?.();
    const gameRef = this.getGame?.();
    const pixi = this._getPixi();

    const hasSettings = Boolean(params && Object.prototype.hasOwnProperty.call(params, "settings") && params.settings != null);
    const hasSunlight = Boolean(params && Object.prototype.hasOwnProperty.call(params, "sunlight") && params.sunlight !== undefined);
    const hasExplicitLinear = Boolean(params && Object.prototype.hasOwnProperty.call(params, "explicitLinearSegments") && params.explicitLinearSegments !== undefined);

    const cfg = hasSettings
      ? params.settings
      : (this.getSettings?.() ?? this.lastFlushParams?.settings ?? DEFAULT_FLUSH_SETTINGS);
    const sunlight = hasSunlight
      ? params.sunlight
      : (this.getSunlight?.() ?? this.lastFlushParams?.sunlight ?? null);
    const explicitLinearSegments = hasExplicitLinear
      ? params.explicitLinearSegments
      : (this.lastFlushParams?.explicitLinearSegments ?? null);

    this.lastFlushParams = {
      settings: cfg,
      sunlight,
      explicitLinearSegments
    };

    const tierId = normalizeQualityTier(cfg.qualityTier);
    const tier = QUALITY_PRESETS[tierId] ?? QUALITY_PRESETS.medium;
    const timeSec = Number.isFinite(Number(params?.timeSec)) && Number(params.timeSec) > 0
      ? Number(params.timeSec)
      : 0;

    if (!canvasRef?.ready || !cfg.enabled || (tier.maxLights <= 0 && !tier.includeSunlight)) {
      this._hideUnusedSprites(0);
      this.activeSprites = 0;
      this.hasAnimatedSources = false;
      this._detachTicker(canvasRef);
      this.stats.activeShadows = 0;
      this.stats.activeParticles = 0;
      this.stats.drawCalls = 0;
      this.stats.skippedVehicles = 0;
      this.stats.skippedHidden = 0;
      this.stats.skippedAuxiliary = 0;
      this.stats.skippedWrongLevel = 0;
      this.stats.poolSize = this.spritePool.length;
      return this.getStats();
    }

    const activeLevelId = resolveActiveLevelId(canvasRef);
    const baseElevation = resolveActiveLevelBaseElevation(canvasRef);
    const ensured = this._ensureContainer(canvasRef, tier.maxSprites, baseElevation);
    if (!ensured) {
      this._detachTicker(canvasRef);
      return this.getStats();
    }

    const texture = this._ensureTexture(cfg.mosaicPixelBias ?? 0);
    const { gridSizePx, gridDistFt } = resolveGridInfo(canvasRef);
    const isGM = Boolean(gameRef?.user?.isGM);
    const vehicleShadowsActive = cfg.skipSelfShadowedVehicles
      ? isVehicleSelfShadowModuleEnabled(gameRef)
      : false;

    const walls = Array.isArray(canvasRef?.walls?.placeables)
      ? canvasRef.walls.placeables
      : [];
    const wallSpatialIndex = walls.length > 0
      ? buildWallSpatialIndex(walls, {
          cellSizePx: gridSizePx * 2,
          activeLevelId,
          allowCrossLevel: cfg.allowElevatedCrossLevel
        })
      : null;

    const pointLights = cfg.enablePointLights
      ? extractPointLights(canvasRef, {
          activeLevelId,
          allowCrossLevel: cfg.allowElevatedCrossLevel,
          isGM
        })
      : [];

    const linearLights = (cfg.enableLinearLights && tier.includeLinearLights)
      ? extractLinearLights(canvasRef, gameRef, {
          activeLevelId,
          allowCrossLevel: cfg.allowElevatedCrossLevel,
          isGM,
          explicitSegments: explicitLinearSegments,
          wallSpatialIndex
        })
      : [];

    const tokens = Array.isArray(canvasRef?.tokens?.placeables)
      ? canvasRef.tokens.placeables
      : [];

    let skippedVehicles = 0;
    let skippedHidden = 0;
    let skippedAuxiliary = 0;
    let skippedWrongLevel = 0;
    let logicalShadows = 0;
    let usedSprites = 0;
    let anyAnimated = false;

    const maxSprites = Math.max(0, tier.maxSprites);
    const invTexSize = 1 / SHADOW_TEXTURE_SIZE;
    const particleDensity = clamp(cfg.shadowParticleDensity ?? 1.0, 0.5, 1.5);

    for (let i = 0; i < tokens.length; i += 1) {
      if (usedSprites >= maxSprites) break;
      const token = tokens[i];
      const check = evaluateTokenEligibility(token, {
        isGM,
        activeLevelId,
        allowCrossLevel: cfg.allowElevatedCrossLevel,
        skipSelfShadowedVehicles: cfg.skipSelfShadowedVehicles,
        vehicleShadowsActive,
        gameRef
      });

      if (!check.eligible) {
        if (check.reason === "vehicle-self-shadow") skippedVehicles += 1;
        else if (check.reason === "hidden-spoiler") skippedHidden += 1;
        else if (check.reason === "auxiliary") skippedAuxiliary += 1;
        else if (check.reason === "wrong-level") skippedWrongLevel += 1;
        continue;
      }

      const tokenState = extractTokenState(token, gridSizePx, activeLevelId, gameRef);
      if (!tokenState) continue;

      const descriptors = solveTokenShadows(tokenState, {
        pointLights,
        linearLights,
        sunlight,
        maxLights: tier.maxLights,
        includeLinearLights: cfg.enableLinearLights && tier.includeLinearLights,
        includeSunlight: cfg.enableSunlight && tier.includeSunlight,
        gridSizePx,
        gridDistFt,
        maxShadowLengthGrid: cfg.maxShadowLengthGrid,
        shadowOpacity: cfg.shadowOpacity,
        softnessScale: cfg.softnessScale,
        alphaMultiplier: tier.alphaMultiplier,
        softnessMultiplier: tier.softnessMultiplier,
        walls,
        wallSpatialIndex,
        activeLevelId,
        allowCrossLevel: cfg.allowElevatedCrossLevel,
        timeSec
      });
      if (descriptors.length === 0) continue;

      const particles = expandShadowsToParticles(tokenState, descriptors, {
        slicesPerSource: tier.slicesPerSource ?? 16,
        particleDensity,
        contactShadow: tier.contactShadow !== false,
        softnessScale: (cfg.softnessScale ?? 1.2) * tier.softnessMultiplier
      });
      if (particles.length === 0) continue;

      let emittedForToken = 0;
      for (let j = 0; j < particles.length; j += 1) {
        if (usedSprites >= maxSprites) break;
        const p = particles[j];
        const sp = this._acquireSprite(usedSprites, pixi, texture);
        if (!sp) break;

        sp.visible = true;
        sp.x = p.x;
        sp.y = p.y;
        sp.rotation = p.rotation;
        if (sp.scale && typeof sp.scale.set === "function") {
          sp.scale.set(p.widthPx * invTexSize, p.heightPx * invTexSize);
        } else {
          sp.scale = { x: p.widthPx * invTexSize, y: p.heightPx * invTexSize };
        }
        sp.alpha = p.alpha;
        sp.tint = p.tint;
        if (p.animated) anyAnimated = true;
        usedSprites += 1;
        emittedForToken += 1;
      }

      if (emittedForToken > 0) {
        logicalShadows += descriptors.length;
      }
    }

    this._hideUnusedSprites(usedSprites);
    this.activeSprites = usedSprites;
    this.hasAnimatedSources = anyAnimated;

    // Strict 0.00 ms idle: ticker ONLY runs on `high` tier while animated lights exist
    this._syncTicker(canvasRef, Boolean(tier.allowDynamicTicker && anyAnimated && usedSprites > 0));

    this.stats.activeShadows = logicalShadows;
    this.stats.activeParticles = usedSprites;
    this.stats.drawCalls = usedSprites > 0 ? 1 : 0;
    this.stats.skippedVehicles = skippedVehicles;
    this.stats.skippedHidden = skippedHidden;
    this.stats.skippedAuxiliary = skippedAuxiliary;
    this.stats.skippedWrongLevel = skippedWrongLevel;
    this.stats.poolSize = this.spritePool.length;
    this.stats.textureSize = SHADOW_TEXTURE_SIZE;

    return this.getStats();
  }

  getStats() {
    const isGM = Boolean(this.getGame?.()?.user?.isGM);
    return {
      ...this.stats,
      skippedHidden: isGM ? this.stats.skippedHidden : 0
    };
  }

  /**
   * Complete teardown invoked on `canvasTearDown`: detaches Ticker, removes
   * ParticleContainer from scene graph, destroys pooled sprites and procedural texture.
   */
  tearDown(canvasRef = null) {
    this.lifecycleGeneration += 1;
    this._cancelPendingFlush();
    this._detachTicker(canvasRef);
    this.dirty = true;
    this.lastFlushMs = 0;
    this.hasAnimatedSources = false;
    this.lastFlushParams = null;

    if (this.container) {
      if (this.container.parent && typeof this.container.parent.removeChild === "function") {
        try {
          this.container.parent.removeChild(this.container);
        } catch (_err) {
          /* ignore */
        }
      }
      if (typeof this.container.destroy === "function") {
        try {
          this.container.destroy({ children: true, texture: false, baseTexture: false });
        } catch (_err) {
          /* ignore */
        }
      }
      this.container = null;
    }

    this.spritePool.length = 0;
    this.activeSprites = 0;

    if (this.texture && typeof this.texture.destroy === "function") {
      try {
        this.texture.destroy(true);
      } catch (_err) {
        /* ignore */
      }
    }
    this.texture = null;
    this.textureBias = null;

    this.stats.drawCalls = 0;
    this.stats.activeShadows = 0;
    this.stats.activeParticles = 0;
    this.stats.activeTickers = 0;
    this.stats.poolSize = 0;
    this.stats.containerCount = 0;
    this.stats.skippedVehicles = 0;
    this.stats.skippedHidden = 0;
    this.stats.skippedAuxiliary = 0;
    this.stats.skippedWrongLevel = 0;
  }
}
