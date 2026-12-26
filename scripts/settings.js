/**
 * NYAHR Dynamic Shadows — Settings Registry & Hot-Path Memory Cache
 *
 * Exposes strictly 4 native `config: true` controls + 1 `registerMenu` launcher.
 * Advanced options are stored as `config: false` settings editable through the
 * grouped settings panel (`nyahr-hub` when available, pure-DOM fallback otherwise).
 * Uses a WeakMap keyed by `game.settings` reference + `onChange` invalidation so
 * rendering hot paths perform zero `game.settings.get` lookups.
 */

import {
  MODULE_ID,
  QUALITY_TIERS,
  SETTINGS_KEYS,
  SETTING_DEFAULTS,
  clamp,
  normalizeQualityTier
} from "./constants.js";

const cacheBySettingsStore = new WeakMap();
const FALLBACK_CACHE = new Map();
const changeListeners = new Set();

function getSettingsStore(gameRef = globalThis.game) {
  return gameRef?.settings ?? null;
}

function getCacheMap(gameRef = globalThis.game) {
  const store = getSettingsStore(gameRef);
  if (!store || typeof store !== "object") return FALLBACK_CACHE;
  let map = cacheBySettingsStore.get(store);
  if (!map) {
    map = new Map();
    cacheBySettingsStore.set(store, map);
  }
  return map;
}

export function onSettingChanged(listener) {
  if (typeof listener === "function") changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function notifyChange(key, value) {
  for (const listener of changeListeners) {
    try {
      listener(key, value);
    } catch (err) {
      console.error(`[${MODULE_ID}] Setting listener error for "${key}":`, err);
    }
  }
}

export function invalidateSettingCache(key = null, gameRef = globalThis.game) {
  const map = getCacheMap(gameRef);
  if (key === null || key === undefined) {
    map.clear();
  } else {
    map.delete(key);
  }
}

export function getCachedSetting(key, fallback = undefined, gameRef = globalThis.game) {
  const map = getCacheMap(gameRef);
  if (map.has(key)) return map.get(key);

  const defaultValue = fallback !== undefined ? fallback : SETTING_DEFAULTS[key];
  const store = getSettingsStore(gameRef);
  if (!store || typeof store.get !== "function") {
    return defaultValue;
  }

  try {
    const val = store.get(MODULE_ID, key);
    const resolved = val === undefined ? defaultValue : val;
    map.set(key, resolved);
    return resolved;
  } catch (_err) {
    return defaultValue;
  }
}

export function getSettingsSnapshot(gameRef = globalThis.game) {
  return {
    enabled: Boolean(getCachedSetting(SETTINGS_KEYS.ENABLED, true, gameRef)),
    qualityTier: normalizeQualityTier(getCachedSetting(SETTINGS_KEYS.QUALITY_TIER, "medium", gameRef)),
    shadowOpacity: clamp(getCachedSetting(SETTINGS_KEYS.SHADOW_OPACITY, SETTING_DEFAULTS[SETTINGS_KEYS.SHADOW_OPACITY], gameRef), 0, 1),
    skipSelfShadowedVehicles: Boolean(getCachedSetting(SETTINGS_KEYS.SKIP_SELF_SHADOWED_VEHICLES, true, gameRef)),
    enablePointLights: Boolean(getCachedSetting(SETTINGS_KEYS.ENABLE_POINT_LIGHTS, true, gameRef)),
    enableLinearLights: Boolean(getCachedSetting(SETTINGS_KEYS.ENABLE_LINEAR_LIGHTS, true, gameRef)),
    enableSunlight: Boolean(getCachedSetting(SETTINGS_KEYS.ENABLE_SUNLIGHT, true, gameRef)),
    maxShadowLengthGrid: clamp(getCachedSetting(SETTINGS_KEYS.MAX_SHADOW_LENGTH_GRID, 2.5, gameRef), 0.5, 6),
    softnessScale: clamp(getCachedSetting(SETTINGS_KEYS.SOFTNESS_SCALE, 1.2, gameRef), 0.5, 2.5),
    shadowParticleDensity: clamp(getCachedSetting(SETTINGS_KEYS.PARTICLE_DENSITY, SETTING_DEFAULTS[SETTINGS_KEYS.PARTICLE_DENSITY], gameRef), 0.5, 1.5),
    mosaicPixelBias: clamp(getCachedSetting(SETTINGS_KEYS.MOSAIC_PIXEL_BIAS, SETTING_DEFAULTS[SETTINGS_KEYS.MOSAIC_PIXEL_BIAS], gameRef), 0, 1),
    allowElevatedCrossLevel: Boolean(getCachedSetting(SETTINGS_KEYS.ALLOW_CROSS_LEVEL, false, gameRef)),
    sunlightDefaultEnabled: Boolean(getCachedSetting(SETTINGS_KEYS.SUNLIGHT_DEFAULT_ENABLED, false, gameRef))
  };
}

export function getSettingsCacheStats(gameRef = globalThis.game) {
  const map = getCacheMap(gameRef);
  return {
    entries: map.size,
    listeners: changeListeners.size
  };
}

/**
 * Registers module settings (strictly 4 visible `config: true` items + 1 menu).
 */
export function registerModuleSettings({ menuType = null, gameRef = globalThis.game } = {}) {
  const store = getSettingsStore(gameRef);
  if (!store || typeof store.register !== "function") return;

  const register = (key, data) => {
    store.register(MODULE_ID, key, {
      ...data,
      onChange: (value) => {
        const map = getCacheMap(gameRef);
        map.set(key, value);
        notifyChange(key, value);
      }
    });
  };

  // --- 4 Core Visible Native Settings (`config: true`) ---
  register(SETTINGS_KEYS.ENABLED, {
    name: "NYAHR_DS.Settings.Enabled.Name",
    hint: "NYAHR_DS.Settings.Enabled.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.ENABLED]
  });

  register(SETTINGS_KEYS.QUALITY_TIER, {
    name: "NYAHR_DS.Settings.QualityTier.Name",
    hint: "NYAHR_DS.Settings.QualityTier.Hint",
    scope: "client",
    config: true,
    type: String,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.QUALITY_TIER],
    choices: {
      off: "NYAHR_DS.Quality.Off",
      low: "NYAHR_DS.Quality.Low",
      medium: "NYAHR_DS.Quality.Medium",
      high: "NYAHR_DS.Quality.High"
    }
  });

  register(SETTINGS_KEYS.SHADOW_OPACITY, {
    name: "NYAHR_DS.Settings.ShadowOpacity.Name",
    hint: "NYAHR_DS.Settings.ShadowOpacity.Hint",
    scope: "client",
    config: true,
    type: Number,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.SHADOW_OPACITY],
    range: { min: 0, max: 1, step: 0.05 }
  });

  register(SETTINGS_KEYS.SKIP_SELF_SHADOWED_VEHICLES, {
    name: "NYAHR_DS.Settings.SkipVehicles.Name",
    hint: "NYAHR_DS.Settings.SkipVehicles.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.SKIP_SELF_SHADOWED_VEHICLES]
  });

  // --- Advanced Settings (`config: false`, managed via grouped panel) ---
  register(SETTINGS_KEYS.ENABLE_POINT_LIGHTS, {
    name: "NYAHR_DS.Settings.EnablePointLights.Name",
    hint: "NYAHR_DS.Settings.EnablePointLights.Hint",
    scope: "client",
    config: false,
    type: Boolean,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.ENABLE_POINT_LIGHTS]
  });

  register(SETTINGS_KEYS.ENABLE_LINEAR_LIGHTS, {
    name: "NYAHR_DS.Settings.EnableLinearLights.Name",
    hint: "NYAHR_DS.Settings.EnableLinearLights.Hint",
    scope: "client",
    config: false,
    type: Boolean,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.ENABLE_LINEAR_LIGHTS]
  });

  register(SETTINGS_KEYS.ENABLE_SUNLIGHT, {
    name: "NYAHR_DS.Settings.EnableSunlight.Name",
    hint: "NYAHR_DS.Settings.EnableSunlight.Hint",
    scope: "client",
    config: false,
    type: Boolean,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.ENABLE_SUNLIGHT]
  });

  register(SETTINGS_KEYS.MAX_SHADOW_LENGTH_GRID, {
    name: "NYAHR_DS.Settings.MaxShadowLength.Name",
    hint: "NYAHR_DS.Settings.MaxShadowLength.Hint",
    scope: "client",
    config: false,
    type: Number,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.MAX_SHADOW_LENGTH_GRID],
    range: { min: 0.5, max: 6, step: 0.25 }
  });

  register(SETTINGS_KEYS.SOFTNESS_SCALE, {
    name: "NYAHR_DS.Settings.SoftnessScale.Name",
    hint: "NYAHR_DS.Settings.SoftnessScale.Hint",
    scope: "client",
    config: false,
    type: Number,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.SOFTNESS_SCALE],
    range: { min: 0.5, max: 2.5, step: 0.1 }
  });

  register(SETTINGS_KEYS.PARTICLE_DENSITY, {
    name: "NYAHR_DS.Settings.ParticleDensity.Name",
    hint: "NYAHR_DS.Settings.ParticleDensity.Hint",
    scope: "client",
    config: false,
    type: Number,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.PARTICLE_DENSITY],
    range: { min: 0.5, max: 1.5, step: 0.25 }
  });

  register(SETTINGS_KEYS.MOSAIC_PIXEL_BIAS, {
    name: "NYAHR_DS.Settings.MosaicBias.Name",
    hint: "NYAHR_DS.Settings.MosaicBias.Hint",
    scope: "client",
    config: false,
    type: Number,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.MOSAIC_PIXEL_BIAS],
    range: { min: 0, max: 1, step: 0.1 }
  });

  register(SETTINGS_KEYS.ALLOW_CROSS_LEVEL, {
    name: "NYAHR_DS.Settings.AllowCrossLevel.Name",
    hint: "NYAHR_DS.Settings.AllowCrossLevel.Hint",
    scope: "world",
    config: false,
    type: Boolean,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.ALLOW_CROSS_LEVEL]
  });

  register(SETTINGS_KEYS.SUNLIGHT_DEFAULT_ENABLED, {
    name: "NYAHR_DS.Settings.SunlightDefault.Name",
    hint: "NYAHR_DS.Settings.SunlightDefault.Hint",
    scope: "world",
    config: false,
    type: Boolean,
    default: SETTING_DEFAULTS[SETTINGS_KEYS.SUNLIGHT_DEFAULT_ENABLED]
  });

  // --- Single Grouped Settings Menu Launcher ---
  if (typeof store.registerMenu === "function" && menuType) {
    store.registerMenu(MODULE_ID, SETTINGS_KEYS.SETTINGS_MENU, {
      name: "NYAHR_DS.Settings.Menu.Name",
      label: "NYAHR_DS.Settings.Menu.Label",
      hint: "NYAHR_DS.Settings.Menu.Hint",
      icon: "fa-solid fa-sliders",
      type: menuType,
      restricted: false
    });
  }
}

export { QUALITY_TIERS };
