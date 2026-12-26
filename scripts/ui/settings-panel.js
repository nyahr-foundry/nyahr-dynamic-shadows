/**
 * NYAHR Dynamic Shadows — Grouped Settings Panel
 *
 * Prefers `nyahr-hub.api.openGroupedSettingsPanel(spec, opts)` when `nyahr-hub` is active.
 * Provides a clean singleton pure-DOM ApplicationV2 fallback when running standalone.
 */

import {
  HUB_MODULE_ID,
  MODULE_ID,
  SETTINGS_KEYS,
  SETTINGS_PANEL_ID,
  SETTING_DEFAULTS
} from "../constants.js";
import { dsLocalize } from "../i18n.js";
import { invalidateSettingCache } from "../settings.js";

class FallbackApplicationV2 {
  constructor(options = {}) {
    this.options = options;
    this.rendered = false;
    this.element = null;
  }
  async render() {
    this.rendered = true;
    return this;
  }
  async close() {
    this.rendered = false;
    this.element = null;
    return this;
  }
  bringToFront() {}
}

const BaseApplicationV2 =
  globalThis.foundry?.applications?.api?.ApplicationV2 ?? FallbackApplicationV2;

let fallbackInstance = null;

function isUserGM() {
  return Boolean(globalThis.game?.user?.isGM);
}

function readSetting(key, fallback) {
  try {
    const val = globalThis.game?.settings?.get?.(MODULE_ID, key);
    return val === undefined ? fallback : val;
  } catch (_err) {
    return fallback;
  }
}

async function writeSetting(item, rawValue) {
  if (item.scope === "world" && !isUserGM()) {
    return { ok: false, reason: "gm-required" };
  }
  if (typeof globalThis.game?.settings?.set !== "function") {
    return { ok: false, reason: "unavailable" };
  }
  let value = rawValue;
  if (item.type === "boolean") value = Boolean(rawValue);
  else if (item.type === "range" || item.type === "number") {
    const n = (rawValue === "" || rawValue === null || rawValue === undefined) ? NaN : Number(rawValue);
    value = Number.isFinite(n) ? n : Number(item.default ?? 0);
    if (item.range && typeof item.range === "object") {
      const min = Number(item.range.min);
      const max = Number(item.range.max);
      if (Number.isFinite(min) && value < min) value = min;
      if (Number.isFinite(max) && value > max) value = max;
    }
  } else if (item.type === "select" || item.type === "text") {
    value = String(rawValue ?? "");
  }
  try {
    await globalThis.game.settings.set(MODULE_ID, item.key, value);
    invalidateSettingCache(item.key);
    return { ok: true, value };
  } catch (err) {
    console.error(`[${MODULE_ID}] Failed to save setting "${item.key}":`, err);
    return { ok: false, reason: "write-error", error: err };
  }
}

export function buildShadowSettingsSpec(gameRef = globalThis.game) {
  return {
    id: SETTINGS_PANEL_ID,
    moduleId: MODULE_ID,
    title: dsLocalize("NYAHR_DS.SettingsPanel.Title", "Dynamic Shadows Settings", null, gameRef),
    subtitle: dsLocalize("NYAHR_DS.SettingsPanel.Subtitle", "Grouped lighting, projection quality, and multi-level options.", null, gameRef),
    icon: "fa-solid fa-sliders",
    width: 680,
    height: 490,
    tabs: [
      {
        id: "core",
        label: dsLocalize("NYAHR_DS.SettingsPanel.TabCore", "Core & Quality", null, gameRef),
        icon: "fa-solid fa-gauge-high",
        sections: [
          {
            id: "core-switches",
            title: dsLocalize("NYAHR_DS.SettingsPanel.SecCore", "General Switches", null, gameRef),
            items: [
              {
                key: SETTINGS_KEYS.ENABLED,
                type: "boolean",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.ENABLED],
                label: "NYAHR_DS.Settings.Enabled.Name",
                hint: "NYAHR_DS.Settings.Enabled.Hint"
              },
              {
                key: SETTINGS_KEYS.QUALITY_TIER,
                type: "select",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.QUALITY_TIER],
                label: "NYAHR_DS.Settings.QualityTier.Name",
                hint: "NYAHR_DS.Settings.QualityTier.Hint",
                choices: {
                  off: dsLocalize("NYAHR_DS.Quality.Off", "Off (0 lights)", null, gameRef),
                  low: dsLocalize("NYAHR_DS.Quality.Low", "Low (1 light, static)", null, gameRef),
                  medium: dsLocalize("NYAHR_DS.Quality.Medium", "Medium (2 lights, linear)", null, gameRef),
                  high: dsLocalize("NYAHR_DS.Quality.High", "High (3 lights, dynamic)", null, gameRef)
                }
              },
              {
                key: SETTINGS_KEYS.SHADOW_OPACITY,
                type: "range",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.SHADOW_OPACITY],
                range: { min: 0, max: 1, step: 0.05 },
                label: "NYAHR_DS.Settings.ShadowOpacity.Name",
                hint: "NYAHR_DS.Settings.ShadowOpacity.Hint"
              },
              {
                key: SETTINGS_KEYS.SKIP_SELF_SHADOWED_VEHICLES,
                type: "boolean",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.SKIP_SELF_SHADOWED_VEHICLES],
                label: "NYAHR_DS.Settings.SkipVehicles.Name",
                hint: "NYAHR_DS.Settings.SkipVehicles.Hint"
              }
            ]
          }
        ]
      },
      {
        id: "sources",
        label: dsLocalize("NYAHR_DS.SettingsPanel.TabSources", "Light Sources", null, gameRef),
        icon: "fa-solid fa-lightbulb",
        sections: [
          {
            id: "source-types",
            title: dsLocalize("NYAHR_DS.SettingsPanel.SecSources", "Active Contributors", null, gameRef),
            items: [
              {
                key: SETTINGS_KEYS.ENABLE_POINT_LIGHTS,
                type: "boolean",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.ENABLE_POINT_LIGHTS],
                label: "NYAHR_DS.Settings.EnablePointLights.Name",
                hint: "NYAHR_DS.Settings.EnablePointLights.Hint"
              },
              {
                key: SETTINGS_KEYS.ENABLE_LINEAR_LIGHTS,
                type: "boolean",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.ENABLE_LINEAR_LIGHTS],
                label: "NYAHR_DS.Settings.EnableLinearLights.Name",
                hint: "NYAHR_DS.Settings.EnableLinearLights.Hint"
              },
              {
                key: SETTINGS_KEYS.ENABLE_SUNLIGHT,
                type: "boolean",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.ENABLE_SUNLIGHT],
                label: "NYAHR_DS.Settings.EnableSunlight.Name",
                hint: "NYAHR_DS.Settings.EnableSunlight.Hint"
              }
            ]
          },
          {
            id: "projection-tuning",
            title: dsLocalize("NYAHR_DS.SettingsPanel.SecProjection", "Projection Tuning", null, gameRef),
            items: [
              {
                key: SETTINGS_KEYS.MAX_SHADOW_LENGTH_GRID,
                type: "range",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.MAX_SHADOW_LENGTH_GRID],
                range: { min: 0.5, max: 6, step: 0.25 },
                label: "NYAHR_DS.Settings.MaxShadowLength.Name",
                hint: "NYAHR_DS.Settings.MaxShadowLength.Hint"
              },
              {
                key: SETTINGS_KEYS.SOFTNESS_SCALE,
                type: "range",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.SOFTNESS_SCALE],
                range: { min: 0.5, max: 2.5, step: 0.1 },
                label: "NYAHR_DS.Settings.SoftnessScale.Name",
                hint: "NYAHR_DS.Settings.SoftnessScale.Hint"
              },
              {
                key: SETTINGS_KEYS.PARTICLE_DENSITY,
                type: "range",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.PARTICLE_DENSITY],
                range: { min: 0.5, max: 1.5, step: 0.25 },
                label: "NYAHR_DS.Settings.ParticleDensity.Name",
                hint: "NYAHR_DS.Settings.ParticleDensity.Hint"
              },
              {
                key: SETTINGS_KEYS.MOSAIC_PIXEL_BIAS,
                type: "range",
                scope: "client",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.MOSAIC_PIXEL_BIAS],
                range: { min: 0, max: 1, step: 0.1 },
                label: "NYAHR_DS.Settings.MosaicBias.Name",
                hint: "NYAHR_DS.Settings.MosaicBias.Hint"
              }
            ]
          }
        ]
      },
      {
        id: "world",
        label: dsLocalize("NYAHR_DS.SettingsPanel.TabWorld", "World Rules", null, gameRef),
        icon: "fa-solid fa-layer-group",
        sections: [
          {
            id: "world-rules",
            title: dsLocalize("NYAHR_DS.SettingsPanel.SecWorld", "GM World Settings", null, gameRef),
            items: [
              {
                key: SETTINGS_KEYS.ALLOW_CROSS_LEVEL,
                type: "boolean",
                scope: "world",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.ALLOW_CROSS_LEVEL],
                label: "NYAHR_DS.Settings.AllowCrossLevel.Name",
                hint: "NYAHR_DS.Settings.AllowCrossLevel.Hint"
              },
              {
                key: SETTINGS_KEYS.SUNLIGHT_DEFAULT_ENABLED,
                type: "boolean",
                scope: "world",
                default: SETTING_DEFAULTS[SETTINGS_KEYS.SUNLIGHT_DEFAULT_ENABLED],
                label: "NYAHR_DS.Settings.SunlightDefault.Name",
                hint: "NYAHR_DS.Settings.SunlightDefault.Hint"
              }
            ]
          }
        ]
      }
    ]
  };
}

export function renderFallbackSettingsDOM(host, spec, state, onClose) {
  const doc = host.ownerDocument ?? globalThis.document;
  if (!doc) return;
  host.replaceChildren();

  state.isResetting = Boolean(state.isResetting);

  const panelId = `${spec.id}-tabpanel`;
  const tabIdFor = (tabId) => `${spec.id}-tab-${tabId}`;

  const shell = doc.createElement("div");
  shell.className = "nds-panel-shell";
  shell.setAttribute("aria-busy", state.isResetting ? "true" : "false");

  const header = doc.createElement("div");
  header.className = "nds-panel-header";
  const titleWrap = doc.createElement("div");
  const h2 = doc.createElement("h2");
  h2.className = "nds-panel-title";
  h2.textContent = spec.title;
  const sub = doc.createElement("p");
  sub.className = "nds-panel-sub";
  sub.textContent = spec.subtitle;
  titleWrap.append(h2, sub);
  header.appendChild(titleWrap);
  shell.appendChild(header);

  const nav = doc.createElement("div");
  nav.className = "nds-tab-nav";
  nav.setAttribute("role", "tablist");

  const body = doc.createElement("div");
  body.className = "nds-tab-body";
  body.id = panelId;
  body.setAttribute("role", "tabpanel");

  const tabs = spec.tabs ?? [];
  if (!tabs.some((t) => t.id === state.activeTab)) {
    state.activeTab = tabs[0]?.id ?? "core";
  }
  body.setAttribute("aria-labelledby", tabIdFor(state.activeTab));

  const collectItems = (tabList) => {
    const out = [];
    for (const tab of tabList) {
      for (const section of tab?.sections ?? []) {
        for (const item of section?.items ?? []) {
          out.push(item);
        }
      }
    }
    return out;
  };

  const tabButtons = [];

  const renderTabContent = () => {
    body.replaceChildren();
    const tab = tabs.find((t) => t.id === state.activeTab);
    if (!tab) return;
    body.setAttribute("aria-labelledby", tabIdFor(tab.id));

    for (const section of tab.sections ?? []) {
      const secEl = doc.createElement("section");
      secEl.className = "nds-section";
      const secTitle = doc.createElement("h3");
      secTitle.className = "nds-section-title";
      secTitle.textContent = section.title;
      secEl.appendChild(secTitle);

      for (const item of section.items ?? []) {
        const isWorldLocked = item.scope === "world" && !isUserGM();
        const inputId = `${spec.id}-field-${item.key}`;
        const row = doc.createElement("div");
        row.className = "nds-row";

        const meta = doc.createElement("div");
        meta.className = "nds-row-meta";
        const label = doc.createElement("label");
        label.className = "nds-row-label";
        label.htmlFor = inputId;
        label.setAttribute?.("for", inputId);
        label.textContent = dsLocalize(item.label, item.key);
        const hint = doc.createElement("div");
        hint.className = "nds-row-hint";
        hint.textContent = dsLocalize(item.hint, "");
        meta.append(label, hint);

        const ctrl = doc.createElement("div");
        ctrl.className = "nds-row-ctrl";
        const currentVal = readSetting(item.key, item.default);

        if (item.type === "boolean") {
          const input = doc.createElement("input");
          input.id = inputId;
          input.type = "checkbox";
          input.className = "nds-checkbox";
          input.checked = Boolean(currentVal);
          input.disabled = isWorldLocked;
          input.addEventListener("change", async () => {
            const prev = !input.checked;
            const res = await writeSetting(item, input.checked);
            if (!res.ok) input.checked = prev;
          });
          ctrl.appendChild(input);
        } else if (item.type === "select") {
          const select = doc.createElement("select");
          select.id = inputId;
          select.className = "nds-select";
          select.disabled = isWorldLocked;
          for (const [k, v] of Object.entries(item.choices ?? {})) {
            const opt = doc.createElement("option");
            opt.value = k;
            opt.textContent = String(v);
            if (String(currentVal) === k) opt.selected = true;
            select.appendChild(opt);
          }
          select.addEventListener("change", async () => {
            const prev = String(readSetting(item.key, item.default));
            const res = await writeSetting(item, select.value);
            if (!res.ok) select.value = prev;
          });
          ctrl.appendChild(select);
        } else if (item.type === "range") {
          const wrap = doc.createElement("div");
          wrap.className = "nds-range-wrap";
          const input = doc.createElement("input");
          input.id = inputId;
          input.type = "range";
          input.className = "nds-range";
          input.min = String(item.range?.min ?? 0);
          input.max = String(item.range?.max ?? 1);
          input.step = String(item.range?.step ?? 0.1);
          input.value = String(currentVal);
          input.disabled = isWorldLocked;
          const out = doc.createElement("span");
          out.className = "nds-range-val";
          out.textContent = String(currentVal);
          input.addEventListener("input", () => {
            out.textContent = input.value;
          });
          input.addEventListener("change", async () => {
            const prev = String(readSetting(item.key, item.default));
            const res = await writeSetting(item, input.value);
            if (!res.ok) {
              input.value = prev;
              out.textContent = prev;
            } else {
              const saved = String(res.value);
              input.value = saved;
              out.textContent = saved;
            }
          });
          wrap.append(input, out);
          ctrl.appendChild(wrap);
        }

        row.append(meta, ctrl);
        secEl.appendChild(row);
      }

      body.appendChild(secEl);
    }
  };

  const activateTab = (tabId, { focus = false } = {}) => {
    state.activeTab = tabId;
    let activeBtn = null;
    for (let i = 0; i < tabButtons.length; i += 1) {
      const btn = tabButtons[i];
      const active = tabs[i]?.id === tabId;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.setAttribute("tabindex", active ? "0" : "-1");
      if (active) activeBtn = btn;
    }
    renderTabContent();
    if (focus && activeBtn && typeof activeBtn.focus === "function") {
      activeBtn.focus();
    }
  };

  for (let i = 0; i < tabs.length; i += 1) {
    const tab = tabs[i];
    const isActive = tab.id === state.activeTab;
    const btn = doc.createElement("button");
    btn.id = tabIdFor(tab.id);
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-controls", panelId);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
    btn.setAttribute("tabindex", isActive ? "0" : "-1");
    btn.className = `nds-tab-btn${isActive ? " is-active" : ""}`;
    btn.textContent = tab.label;
    btn.addEventListener("click", () => {
      activateTab(tab.id, { focus: false });
    });
    btn.addEventListener("keydown", (event) => {
      const count = tabs.length;
      if (count <= 0) return;
      let nextIdx = -1;
      if (event.key === "ArrowRight") nextIdx = (i + 1) % count;
      else if (event.key === "ArrowLeft") nextIdx = (i - 1 + count) % count;
      else if (event.key === "Home") nextIdx = 0;
      else if (event.key === "End") nextIdx = count - 1;
      if (nextIdx < 0) return;
      event.preventDefault?.();
      activateTab(tabs[nextIdx].id, { focus: true });
    });
    tabButtons.push(btn);
    nav.appendChild(btn);
  }

  renderTabContent();

  const footer = doc.createElement("div");
  footer.className = "nds-panel-footer";

  const leftActions = doc.createElement("div");
  leftActions.className = "nds-footer-left";

  const resetTabBtn = doc.createElement("button");
  resetTabBtn.type = "button";
  resetTabBtn.className = "nds-btn";
  resetTabBtn.dataset.action = "reset-tab";
  resetTabBtn.disabled = state.isResetting;
  resetTabBtn.textContent = dsLocalize("NYAHR_DS.SettingsPanel.ResetTab", "Reset Tab");

  const resetAllBtn = doc.createElement("button");
  resetAllBtn.type = "button";
  resetAllBtn.className = "nds-btn";
  resetAllBtn.dataset.action = "reset-all";
  resetAllBtn.disabled = state.isResetting;
  resetAllBtn.textContent = dsLocalize("NYAHR_DS.SettingsPanel.ResetAll", "Reset All");

  const syncResetBusyUI = () => {
    const busy = Boolean(state.isResetting);
    shell.setAttribute("aria-busy", busy ? "true" : "false");
    resetTabBtn.disabled = busy;
    resetAllBtn.disabled = busy;
  };

  const performReset = async (items) => {
    if (state.isResetting) return { ok: false, reason: "busy" };
    state.isResetting = true;
    syncResetBusyUI();
    try {
      for (const item of items) {
        if (item.scope === "world" && !isUserGM()) continue;
        await writeSetting(item, item.default);
      }
      renderTabContent();
      return { ok: true };
    } finally {
      state.isResetting = false;
      syncResetBusyUI();
    }
  };

  resetTabBtn.addEventListener("click", () => {
    const activeTabObj = tabs.find((t) => t.id === state.activeTab);
    void performReset(activeTabObj ? collectItems([activeTabObj]) : []);
  });

  resetAllBtn.addEventListener("click", () => {
    void performReset(collectItems(tabs));
  });

  leftActions.append(resetTabBtn, resetAllBtn);

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "nds-btn";
  closeBtn.textContent = dsLocalize("NYAHR_DS.Panel.Close", "Close");
  closeBtn.addEventListener("click", () => onClose?.());

  footer.append(leftActions, closeBtn);

  shell.append(nav, body, footer);
  host.appendChild(shell);
}

class NyahrDynamicShadowsFallbackSettingsApp extends BaseApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: SETTINGS_PANEL_ID,
    classes: ["nyahr-ds-settings-app", "nyahr-ds-app"],
    window: { title: "Dynamic Shadows Settings", resizable: true },
    position: { width: 680, height: 490 }
  };

  constructor({ spec, tab = null } = {}) {
    super();
    this.spec = spec;
    this.uiState = { activeTab: tab ?? spec?.tabs?.[0]?.id ?? "core" };
  }

  get title() {
    return this.spec?.title ?? dsLocalize("NYAHR_DS.SettingsPanel.Title", "Dynamic Shadows Settings");
  }

  async _renderHTML() {
    const doc = this.element?.ownerDocument ?? globalThis.document;
    const host = doc.createElement("div");
    host.className = "nds-root";
    renderFallbackSettingsDOM(host, this.spec, this.uiState, () => this.close());
    return host;
  }

  _replaceHTML(result, content) {
    content.replaceChildren(result);
  }

  async close(options) {
    if (fallbackInstance === this) fallbackInstance = null;
    return super.close(options);
  }
}

export function openDynamicShadowsSettingsPanel({ tab = null } = {}) {
  const spec = buildShadowSettingsSpec();
  const hubMod = globalThis.game?.modules?.get?.(HUB_MODULE_ID) ?? null;
  const hubApi = hubMod
    ? (hubMod.active ? (hubMod.api ?? globalThis.nyahrHub ?? null) : null)
    : (globalThis.nyahrHub ?? null);

  if (typeof hubApi?.openGroupedSettingsPanel === "function") {
    return hubApi.openGroupedSettingsPanel(spec, tab ? { tab } : {});
  }

  if (!fallbackInstance) {
    fallbackInstance = new NyahrDynamicShadowsFallbackSettingsApp({ spec, tab });
  } else {
    fallbackInstance.spec = spec;
    if (tab) fallbackInstance.uiState.activeTab = tab;
  }

  const instance = fallbackInstance;
  const res = instance.render?.({ force: true });
  if (res && typeof res.then === "function") {
    res.then(() => {
      if (fallbackInstance === instance && fallbackInstance?.rendered) {
        fallbackInstance.bringToFront?.();
      }
    }).catch(() => {});
  } else {
    instance.bringToFront?.();
  }
  return instance;
}

export function getSettingsMenuLauncherClass() {
  return class NyahrDynamicShadowsMenuLauncher extends BaseApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: `${SETTINGS_PANEL_ID}-launcher`,
      window: { title: "Dynamic Shadows Settings" }
    };
    async render() {
      openDynamicShadowsSettingsPanel();
      return this;
    }
  };
}
