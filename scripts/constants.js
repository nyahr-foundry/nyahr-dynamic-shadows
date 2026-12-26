/**
 * NYAHR Dynamic Shadows — Canonical Constants, Quality Tiers, and Normalization
 */

export const MODULE_ID = "nyahr-dynamic-shadows";
export const MODULE_VERSION = "1.1.0";
export const FLAG_SCOPE = "nyahr-dynamic-shadows";
export const SUNLIGHT_FLAG_KEY = "sunlight";
export const SOCKET_CHANNEL = `module.${MODULE_ID}`;
export const PANEL_APP_ID = "nyahr-ds-panel-app";
export const SETTINGS_PANEL_ID = "nyahr-ds-settings-panel";

export const LINEAR_LIGHTS_MODULE_ID = "nyahr-linear-lights";
export const TACTICAL_TERRAIN_MODULE_ID = "nyahr-tactical-terrain";
export const SPELL_WALLS_MODULE_ID = "nyahr-spell-walls";
export const VEHICLES_MECHS_MODULE_ID = "nyahr-vehicles-mechs";
export const LEGACY_WALL_HEIGHT_SCOPE = "wall-height";
export const HUB_MODULE_ID = "nyahr-hub";

export const SHADOW_TEXTURE_SIZE = 128;
export const MOSAIC_TEXTURE_SIZE = SHADOW_TEXTURE_SIZE;

export const QUALITY_TIERS = Object.freeze(["off", "low", "medium", "high"]);

export const QUALITY_PRESETS = Object.freeze({
  off: Object.freeze({
    id: "off",
    maxLights: 0,
    includeLinearLights: false,
    includeSunlight: false,
    allowDynamicTicker: false,
    softnessMultiplier: 0,
    alphaMultiplier: 0,
    slicesPerSource: 0,
    contactShadow: false,
    maxSprites: 0
  }),
  low: Object.freeze({
    id: "low",
    maxLights: 1,
    includeLinearLights: false,
    includeSunlight: true,
    allowDynamicTicker: false,
    softnessMultiplier: 0.9,
    alphaMultiplier: 0.88,
    slicesPerSource: 8,
    contactShadow: true,
    maxSprites: 1024
  }),
  medium: Object.freeze({
    id: "medium",
    maxLights: 2,
    includeLinearLights: true,
    includeSunlight: true,
    allowDynamicTicker: false,
    softnessMultiplier: 1.0,
    alphaMultiplier: 1.0,
    slicesPerSource: 16,
    contactShadow: true,
    maxSprites: 2560
  }),
  high: Object.freeze({
    id: "high",
    maxLights: 3,
    includeLinearLights: true,
    includeSunlight: true,
    allowDynamicTicker: true,
    softnessMultiplier: 1.15,
    alphaMultiplier: 1.06,
    slicesPerSource: 24,
    contactShadow: true,
    maxSprites: 4096
  })
});

export const TEMPERATURE_PRESETS = Object.freeze({
  daylight: Object.freeze({
    id: "daylight",
    labelKey: "NYAHR_DS.Temp.Daylight",
    fallbackLabel: "Daylight",
    tint: "#1b2433",
    azimuthDeg: 135,
    elevationDeg: 48,
    intensity: 0.72
  }),
  noon: Object.freeze({
    id: "noon",
    labelKey: "NYAHR_DS.Temp.Noon",
    fallbackLabel: "High Noon",
    tint: "#181d26",
    azimuthDeg: 180,
    elevationDeg: 74,
    intensity: 0.8
  }),
  "golden-hour": Object.freeze({
    id: "golden-hour",
    labelKey: "NYAHR_DS.Temp.GoldenHour",
    fallbackLabel: "Warm Dusk",
    tint: "#2f1e18",
    azimuthDeg: 250,
    elevationDeg: 22,
    intensity: 0.86
  }),
  moonlight: Object.freeze({
    id: "moonlight",
    labelKey: "NYAHR_DS.Temp.Moonlight",
    fallbackLabel: "Moonlight",
    tint: "#0f1c2e",
    azimuthDeg: 315,
    elevationDeg: 38,
    intensity: 0.56
  }),
  overcast: Object.freeze({
    id: "overcast",
    labelKey: "NYAHR_DS.Temp.Overcast",
    fallbackLabel: "Overcast Slate",
    tint: "#242a32",
    azimuthDeg: 160,
    elevationDeg: 62,
    intensity: 0.44
  }),
  "amber-lamp": Object.freeze({
    id: "amber-lamp",
    labelKey: "NYAHR_DS.Temp.AmberLamp",
    fallbackLabel: "Warm Amber",
    tint: "#2c2214",
    azimuthDeg: 110,
    elevationDeg: 34,
    intensity: 0.68
  })
});

export const DEFAULT_SUNLIGHT_CONFIG = Object.freeze({
  enabled: false,
  azimuthDeg: 135,
  elevationDeg: 48,
  intensity: 0.7,
  tint: "#1b2433",
  preset: "daylight"
});

export const SETTINGS_KEYS = Object.freeze({
  ENABLED: "enabled",
  QUALITY_TIER: "qualityTier",
  SHADOW_OPACITY: "shadowOpacity",
  SKIP_SELF_SHADOWED_VEHICLES: "skipSelfShadowedVehicles",
  ENABLE_POINT_LIGHTS: "enablePointLights",
  ENABLE_LINEAR_LIGHTS: "enableLinearLights",
  ENABLE_SUNLIGHT: "enableSunlight",
  MAX_SHADOW_LENGTH_GRID: "maxShadowLengthGrid",
  SOFTNESS_SCALE: "softnessScale",
  PARTICLE_DENSITY: "shadowParticleDensity",
  MOSAIC_PIXEL_BIAS: "mosaicPixelBias",
  ALLOW_CROSS_LEVEL: "allowElevatedCrossLevel",
  SUNLIGHT_DEFAULT_ENABLED: "sunlightDefaultEnabled",
  SETTINGS_MENU: "settingsPanel"
});

export const SETTING_DEFAULTS = Object.freeze({
  [SETTINGS_KEYS.ENABLED]: true,
  [SETTINGS_KEYS.QUALITY_TIER]: "medium",
  [SETTINGS_KEYS.SHADOW_OPACITY]: 0.52,
  [SETTINGS_KEYS.SKIP_SELF_SHADOWED_VEHICLES]: true,
  [SETTINGS_KEYS.ENABLE_POINT_LIGHTS]: true,
  [SETTINGS_KEYS.ENABLE_LINEAR_LIGHTS]: true,
  [SETTINGS_KEYS.ENABLE_SUNLIGHT]: true,
  [SETTINGS_KEYS.MAX_SHADOW_LENGTH_GRID]: 2.5,
  [SETTINGS_KEYS.SOFTNESS_SCALE]: 1.2,
  [SETTINGS_KEYS.PARTICLE_DENSITY]: 1.0,
  [SETTINGS_KEYS.MOSAIC_PIXEL_BIAS]: 0,
  [SETTINGS_KEYS.ALLOW_CROSS_LEVEL]: false,
  [SETTINGS_KEYS.SUNLIGHT_DEFAULT_ENABLED]: false
});

export const PF2E_SIZE_HEIGHT_FT = Object.freeze({
  tiny: 2.5,
  sm: 4,
  small: 4,
  med: 5,
  medium: 5,
  lg: 10,
  large: 10,
  huge: 15,
  grg: 20,
  gargantuan: 20
});

export const AUXILIARY_FLAG_NAMES = Object.freeze([
  "isTurretSubToken",
  "isTerrainTargetToken",
  "isCeilingTargetToken",
  "isWallTarget"
]);

export const SCENE_CONTROL_TOOLS = Object.freeze({
  OPEN_PANEL: "nyahr-ds-open-panel",
  TOGGLE_SHADOWS: "nyahr-ds-toggle-shadows"
});

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

export function normalizeHexTint(value, fallback = "#1b2433") {
  if (typeof value === "number" && Number.isFinite(value)) {
    return `#${(Math.round(value) & 0xffffff).toString(16).padStart(6, "0")}`;
  }
  const s = String(value ?? "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  return fallback;
}

export function hexTintToInt(hex, fallback = 0x1b2433) {
  const normalized = normalizeHexTint(hex, "");
  if (!normalized) return fallback;
  return parseInt(normalized.slice(1), 16);
}

export function normalizeQualityTier(tier) {
  const key = String(tier ?? "").trim().toLowerCase();
  if (key === "balanced") return "medium";
  if (key === "eco") return "low";
  if (key === "ultra") return "high";
  return QUALITY_PRESETS[key] ? key : "medium";
}

export function normalizeSunlightConfig(raw, base = DEFAULT_SUNLIGHT_CONFIG) {
  const src = raw && typeof raw === "object" ? raw : {};
  const presetKey = typeof src.preset === "string" && TEMPERATURE_PRESETS[src.preset]
    ? src.preset
    : base.preset;
  const preset = TEMPERATURE_PRESETS[presetKey] ?? TEMPERATURE_PRESETS.daylight;
  const rawAz = src.azimuthDeg ?? base.azimuthDeg ?? preset.azimuthDeg;
  const azNum = Number.isFinite(Number(rawAz)) ? Number(rawAz) : preset.azimuthDeg;
  const azimuthDeg = ((azNum % 360) + 360) % 360;
  const elevationDeg = clamp(src.elevationDeg ?? base.elevationDeg ?? preset.elevationDeg, 5, 85);
  const intensity = clamp(src.intensity ?? base.intensity ?? preset.intensity, 0, 1);
  const enabled = typeof src.enabled === "boolean" ? src.enabled : Boolean(base.enabled);
  const tint = normalizeHexTint(src.tint ?? base.tint ?? preset.tint, preset.tint);

  return {
    enabled,
    azimuthDeg: Math.round(azimuthDeg * 10) / 10,
    elevationDeg: Math.round(elevationDeg * 10) / 10,
    intensity: Math.round(intensity * 100) / 100,
    tint,
    preset: presetKey
  };
}
