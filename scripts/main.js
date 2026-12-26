/**
 * NYAHR Dynamic Shadows — Entry Point, Lifecycle Hooks, Scene Controls & Public API
 */

import {
  DEFAULT_SUNLIGHT_CONFIG,
  FLAG_SCOPE,
  MODULE_ID,
  MODULE_VERSION,
  SCENE_CONTROL_TOOLS,
  SETTINGS_KEYS,
  SUNLIGHT_FLAG_KEY,
  normalizeQualityTier,
  normalizeSunlightConfig
} from "./constants.js";
import { dsLocalize } from "./i18n.js";
import {
  getSettingsCacheStats,
  getSettingsSnapshot,
  invalidateSettingCache,
  onSettingChanged,
  registerModuleSettings
} from "./settings.js";
import { ShadowBatchRenderer } from "./render/shadow-batch-renderer.js";
import {
  getSocketStats,
  persistSceneSunlight,
  registerShadowSocketListener,
  unregisterShadowSocketListener
} from "./runtime/socket-sync.js";
import {
  getSettingsMenuLauncherClass,
  openDynamicShadowsSettingsPanel
} from "./ui/settings-panel.js";
import { openShadowControlPanel } from "./ui/sunlight-panel.js";

const renderer = new ShadowBatchRenderer({
  getSettings: () => getSettingsSnapshot(),
  getSunlight: () => getCurrentSceneSunlight()
});
let hooksBound = false;
let sceneSunlightOverride = null;
const warnings = [];

function addWarning(msg) {
  const s = String(msg || "").trim();
  if (!s || warnings.includes(s)) return;
  warnings.push(s);
  if (warnings.length > 20) warnings.shift();
}

function getCurrentSceneSunlight(sceneDoc = null) {
  const scene = sceneDoc ?? globalThis.canvas?.scene ?? null;
  const settings = getSettingsSnapshot();
  const base = {
    ...DEFAULT_SUNLIGHT_CONFIG,
    enabled: Boolean(settings.sunlightDefaultEnabled)
  };
  if (sceneSunlightOverride && scene && sceneSunlightOverride.sceneId === scene.id) {
    return normalizeSunlightConfig(sceneSunlightOverride.sunlight, base);
  }
  const flagData = scene?.flags?.[FLAG_SCOPE]?.[SUNLIGHT_FLAG_KEY]
    ?? (typeof scene?.getFlag === "function" ? scene.getFlag(FLAG_SCOPE, SUNLIGHT_FLAG_KEY) : null);
  if (flagData && typeof flagData === "object") {
    return normalizeSunlightConfig(flagData, base);
  }
  return normalizeSunlightConfig(base, base);
}

function runFlushNow(reason = "manual") {
  renderer.markDirty(reason);
  return renderer.flushNow({
    settings: getSettingsSnapshot(),
    sunlight: getCurrentSceneSunlight()
  });
}

function scheduleRefresh(reason = "event") {
  if (!globalThis.canvas?.ready) return;
  renderer.scheduleFlush(reason);
}

/**
 * Registers left-bar scene control buttons (`nyahr-ds-*` prefix).
 * Compatible with Foundry v14 Object-Map and v13 Array formats.
 */
export function registerSceneControlTools(controls, {
  gameRef = globalThis.game,
  controller = null
} = {}) {
  const ctrl = controller ?? api;
  const needsLegacyOnClick = Number(gameRef?.release?.generation ?? 14) < 13;

  const makeTool = (def, handler) => {
    const tool = {
      ...def,
      button: true,
      onChange: handler
    };
    if (needsLegacyOnClick) tool.onClick = handler;
    return tool;
  };

  const openPanelTool = makeTool(
    {
      name: SCENE_CONTROL_TOOLS.OPEN_PANEL,
      title: dsLocalize("NYAHR_DS.Controls.OpenPanel", "Dynamic Shadows Control Panel", null, gameRef),
      icon: "fa-solid fa-sun",
      visible: true
    },
    () => {
      ctrl.openPanel?.();
    }
  );

  const toggleTool = makeTool(
    {
      name: SCENE_CONTROL_TOOLS.TOGGLE_SHADOWS,
      title: dsLocalize("NYAHR_DS.Controls.ToggleShadows", "Toggle Dynamic Shadows", null, gameRef),
      icon: "fa-solid fa-circle-half-stroke",
      visible: true
    },
    () => {
      void ctrl.toggleShadows?.();
    }
  );

  // Foundry v14 Object-Map format
  if (controls && !Array.isArray(controls) && controls.tokens?.tools) {
    controls.tokens.tools[openPanelTool.name] = openPanelTool;
    controls.tokens.tools[toggleTool.name] = toggleTool;
    return true;
  }

  // Foundry v14 lighting fallback when tokens group absent
  if (controls && !Array.isArray(controls) && controls.lighting?.tools) {
    controls.lighting.tools[openPanelTool.name] = openPanelTool;
    controls.lighting.tools[toggleTool.name] = toggleTool;
    return true;
  }

  // Foundry v13 Array format
  if (Array.isArray(controls)) {
    const group = controls.find((c) => c?.name === "tokens" || c?.name === "token" || c?.name === "lighting");
    if (group?.tools && Array.isArray(group.tools)) {
      group.tools.push(openPanelTool, toggleTool);
      return true;
    }
  }

  return false;
}

const controller = {
  getSettings() {
    return getSettingsSnapshot();
  },
  getSunlight() {
    return getCurrentSceneSunlight();
  },
  getStats() {
    return renderer.getStats();
  },
  async setClientSetting(key, value) {
    if (typeof globalThis.game?.settings?.set === "function") {
      await globalThis.game.settings.set(MODULE_ID, key, value);
    }
    invalidateSettingCache(key);
    runFlushNow(`setting:${key}`);
  },
  async toggleShadows() {
    const current = getSettingsSnapshot().enabled;
    await this.setClientSetting(SETTINGS_KEYS.ENABLED, !current);
    return !current;
  },
  async setQualityTier(tier) {
    const normalized = normalizeQualityTier(tier);
    await this.setClientSetting(SETTINGS_KEYS.QUALITY_TIER, normalized);
    return normalized;
  },
  async setSunlight(patch, { scene = null } = {}) {
    const targetScene = scene ?? globalThis.canvas?.scene ?? null;
    if (!globalThis.game?.user?.isGM) {
      return { ok: false, reason: "gm-required" };
    }
    const res = await persistSceneSunlight(targetScene, patch, {
      gameRef: globalThis.game,
      currentConfig: getCurrentSceneSunlight(targetScene)
    });
    if (res.ok) {
      sceneSunlightOverride = { sceneId: targetScene.id, sunlight: res.sunlight };
      runFlushNow("sunlight:update");
    }
    return res;
  },
  refresh() {
    return runFlushNow("api:refresh");
  },
  openSettingsPanel(opts = {}) {
    return openDynamicShadowsSettingsPanel(opts);
  },
  openPanel() {
    return openShadowControlPanel(controller);
  }
};

export const api = Object.freeze({
  moduleId: MODULE_ID,
  version: MODULE_VERSION,
  openPanel: () => controller.openPanel(),
  openSettingsPanel: (opts) => controller.openSettingsPanel(opts),
  toggleShadows: () => controller.toggleShadows(),
  setQualityTier: (tier) => controller.setQualityTier(tier),
  setSunlight: (patch, opts) => controller.setSunlight(patch, opts),
  getSunlight: () => controller.getSunlight(),
  refresh: () => controller.refresh(),
  getStats: () => controller.getStats(),
  getSettings: () => controller.getSettings(),
  mcp: Object.freeze({
    healthCheck() {
      const s = renderer.getStats();
      const cache = getSettingsCacheStats();
      const socket = getSocketStats();
      return {
        ok: true,
        moduleId: MODULE_ID,
        version: MODULE_VERSION,
        activeTickers: s.activeTickers,
        webglContexts: 0,
        drawCalls: s.drawCalls,
        activeShadows: s.activeShadows,
        activeParticles: s.activeParticles,
        skippedVehicles: s.skippedVehicles,
        skippedHidden: s.skippedHidden,
        skippedAuxiliary: s.skippedAuxiliary,
        skippedWrongLevel: s.skippedWrongLevel,
        textureSize: s.textureSize,
        poolSize: s.poolSize,
        containerCount: s.containerCount,
        recomputeCount: s.recomputeCount,
        cacheStats: {
          ...cache,
          socket
        },
        warnings: [...warnings]
      };
    }
  })
});

function exposeApi() {
  const mod = globalThis.game?.modules?.get?.(MODULE_ID);
  if (mod) mod.api = api;
  globalThis.nyahrDynamicShadows = api;
}

function bindHooks() {
  if (hooksBound || !globalThis.Hooks?.on) return;
  hooksBound = true;

  const Hooks = globalThis.Hooks;

  Hooks.on("init", () => {
    try {
      registerModuleSettings({ menuType: getSettingsMenuLauncherClass() });
      onSettingChanged((key) => {
        if (globalThis.canvas?.ready) {
          scheduleRefresh(`setting:${key}`);
        }
      });
      exposeApi();
    } catch (err) {
      addWarning(`init-error: ${err?.message ?? err}`);
      console.error(`[${MODULE_ID}] Init failed:`, err);
    }
  });

  Hooks.on("ready", () => {
    exposeApi();
    registerShadowSocketListener({
      gameRef: globalThis.game,
      onSunlightUpdated: (sceneId, sunlight) => {
        const activeId = globalThis.canvas?.scene?.id ?? "";
        if (!sceneId || sceneId === activeId) {
          sceneSunlightOverride = { sceneId: activeId || sceneId, sunlight };
          scheduleRefresh("socket:sunlight");
        }
      },
      onForceRefresh: () => {
        scheduleRefresh("socket:refresh");
      }
    });
    if (globalThis.canvas?.ready) {
      runFlushNow("ready");
    }
  });

  Hooks.on("getSceneControlButtons", (controls) => {
    registerSceneControlTools(controls, { gameRef: globalThis.game, controller });
  });

  Hooks.on("canvasReady", () => {
    sceneSunlightOverride = null;
    runFlushNow("canvasReady");
  });

  const onCanvasTearDown = () => {
    sceneSunlightOverride = null;
    renderer.tearDown(globalThis.canvas);
  };
  Hooks.on("canvasTearDown", onCanvasTearDown);
  Hooks.on("canvasTeardown", onCanvasTearDown);

  Hooks.on("refreshToken", (token) => {
    if (token?.isPreview === true) return;
    scheduleRefresh("refreshToken");
  });

  // Event-driven dirty scheduling (zero idle overhead)
  const triggerEvents = [
    ["createToken", "createToken"],
    ["updateToken", "updateToken"],
    ["deleteToken", "deleteToken"],
    ["lightingRefresh", "lightingRefresh"],
    ["sightRefresh", "sightRefresh"],
    ["visibilityRefresh", "visibilityRefresh"],
    ["activateLevel", "activateLevel"],
    ["changeLevel", "changeLevel"],
    ["createAmbientLight", "createAmbientLight"],
    ["updateAmbientLight", "updateAmbientLight"],
    ["deleteAmbientLight", "deleteAmbientLight"],
    ["refreshAmbientLight", "refreshAmbientLight"],
    ["drawAmbientLight", "drawAmbientLight"],
    ["createWall", "createWall"],
    ["updateWall", "updateWall"],
    ["deleteWall", "deleteWall"]
  ];
  for (const [hookName, reason] of triggerEvents) {
    Hooks.on(hookName, () => scheduleRefresh(reason));
  }

  Hooks.on("updateScene", (sceneDoc, changes) => {
    const activeId = globalThis.canvas?.scene?.id;
    if (!activeId || sceneDoc?.id !== activeId) return;
    if (changes?.flags?.[FLAG_SCOPE]?.[SUNLIGHT_FLAG_KEY] !== undefined) {
      sceneSunlightOverride = null;
      scheduleRefresh("updateScene:sunlight");
    } else if (changes?.grid !== undefined || changes?.environment !== undefined) {
      scheduleRefresh("updateScene:env");
    }
  });

  Hooks.on("closeGame", () => {
    unregisterShadowSocketListener();
    renderer.tearDown(globalThis.canvas);
  });
}

bindHooks();

export { renderer, controller };
