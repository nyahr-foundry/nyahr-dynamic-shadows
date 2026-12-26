/**
 * NYAHR Dynamic Shadows — Lightweight ApplicationV2 Control Panel
 *
 * Allows:
 * - All clients: toggle shadows, select quality tier (`off`/`low`/`medium`/`high`),
 *   adjust local shadow opacity, toggle vehicle self-shadow deduplication.
 * - GM only: configure scene directional sunlight/moonlight (toggle, azimuth,
 *   elevation, intensity, plain-named color temperature presets), persisted to
 *   `scene.flags["nyahr-dynamic-shadows"].sunlight` and synced via Socket.
 */

import {
  DEFAULT_SUNLIGHT_CONFIG,
  MODULE_ID,
  PANEL_APP_ID,
  QUALITY_TIERS,
  SETTINGS_KEYS,
  TEMPERATURE_PRESETS,
  normalizeSunlightConfig
} from "../constants.js";
import { dsLocalize } from "../i18n.js";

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

let activePanel = null;

export class ShadowControlPanelApp extends BaseApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: PANEL_APP_ID,
    classes: ["nyahr-ds-app", "nyahr-ds-control-app"],
    window: { title: "Dynamic Shadows", resizable: false },
    position: { width: 420, height: "auto" }
  };

  constructor(controller) {
    super();
    this.controller = controller;
  }

  get title() {
    return dsLocalize("NYAHR_DS.Panel.Title", "Dynamic Shadows");
  }

  async _renderHTML() {
    const doc = this.element?.ownerDocument ?? globalThis.document;
    const shell = doc.createElement("div");
    shell.className = "nds-panel-shell";

    const isGM = Boolean(globalThis.game?.user?.isGM);
    const snap = this.controller.getSettings();
    const sun = normalizeSunlightConfig(this.controller.getSunlight(), DEFAULT_SUNLIGHT_CONFIG);
    const stats = this.controller.getStats();

    // Header
    const header = doc.createElement("div");
    header.className = "nds-panel-header";
    const titleEl = doc.createElement("h2");
    titleEl.className = "nds-panel-title";
    titleEl.textContent = dsLocalize("NYAHR_DS.Panel.Heading", "Dynamic Shadow Control");
    const activeParticles = Number(stats.activeParticles ?? stats.activeShadows ?? 0);
    const badge = doc.createElement("span");
    badge.className = `nds-badge${snap.enabled && snap.qualityTier !== "off" ? " is-on" : ""}`;
    badge.textContent = `${stats.activeShadows} / ${activeParticles} | ${stats.drawCalls} DC`;
    header.append(titleEl, badge);
    shell.appendChild(header);

    // Client Quality Section
    const clientSec = doc.createElement("section");
    clientSec.className = "nds-section";
    const clientTitle = doc.createElement("h3");
    clientTitle.className = "nds-section-title";
    clientTitle.textContent = dsLocalize("NYAHR_DS.Panel.ClientSection", "Client Rendering");
    clientSec.appendChild(clientTitle);

    const toggleRow = doc.createElement("div");
    toggleRow.className = "nds-row";
    const toggleId = `${PANEL_APP_ID}-enabled`;
    const toggleLbl = doc.createElement("label");
    toggleLbl.className = "nds-row-label";
    toggleLbl.htmlFor = toggleId;
    toggleLbl.setAttribute?.("for", toggleId);
    toggleLbl.textContent = dsLocalize("NYAHR_DS.Settings.Enabled.Name", "Enable Dynamic Shadows");
    const toggleInput = doc.createElement("input");
    toggleInput.id = toggleId;
    toggleInput.type = "checkbox";
    toggleInput.className = "nds-checkbox";
    toggleInput.checked = snap.enabled;
    toggleInput.addEventListener("change", () => {
      void this.controller.setClientSetting(SETTINGS_KEYS.ENABLED, toggleInput.checked)
        .then(() => this.render({ force: true }));
    });
    toggleRow.append(toggleLbl, toggleInput);
    clientSec.appendChild(toggleRow);

    const tierRow = doc.createElement("div");
    tierRow.className = "nds-row";
    const tierId = `${PANEL_APP_ID}-quality-tier`;
    const tierLbl = doc.createElement("label");
    tierLbl.className = "nds-row-label";
    tierLbl.htmlFor = tierId;
    tierLbl.setAttribute?.("for", tierId);
    tierLbl.textContent = dsLocalize("NYAHR_DS.Settings.QualityTier.Name", "Shadow Quality Tier");
    const tierSelect = doc.createElement("select");
    tierSelect.id = tierId;
    tierSelect.className = "nds-select";
    for (const tier of QUALITY_TIERS) {
      const opt = doc.createElement("option");
      opt.value = tier;
      opt.textContent = dsLocalize(`NYAHR_DS.Quality.${tier[0].toUpperCase()}${tier.slice(1)}`, tier);
      if (snap.qualityTier === tier) opt.selected = true;
      tierSelect.appendChild(opt);
    }
    tierSelect.addEventListener("change", () => {
      void this.controller.setQualityTier(tierSelect.value)
        .then(() => this.render({ force: true }));
    });
    tierRow.append(tierLbl, tierSelect);
    clientSec.appendChild(tierRow);

    const opRow = doc.createElement("div");
    opRow.className = "nds-row";
    const opId = `${PANEL_APP_ID}-shadow-opacity`;
    const opLbl = doc.createElement("label");
    opLbl.className = "nds-row-label";
    opLbl.htmlFor = opId;
    opLbl.setAttribute?.("for", opId);
    opLbl.textContent = dsLocalize("NYAHR_DS.Settings.ShadowOpacity.Name", "Shadow Opacity");
    const opWrap = doc.createElement("div");
    opWrap.className = "nds-range-wrap";
    const opInput = doc.createElement("input");
    opInput.id = opId;
    opInput.type = "range";
    opInput.className = "nds-range";
    opInput.min = "0";
    opInput.max = "1";
    opInput.step = "0.05";
    opInput.value = String(snap.shadowOpacity);
    const opVal = doc.createElement("span");
    opVal.className = "nds-range-val";
    opVal.textContent = snap.shadowOpacity.toFixed(2);
    opInput.addEventListener("input", () => {
      opVal.textContent = Number(opInput.value).toFixed(2);
    });
    opInput.addEventListener("change", () => {
      void this.controller.setClientSetting(SETTINGS_KEYS.SHADOW_OPACITY, Number(opInput.value));
    });
    opWrap.append(opInput, opVal);
    opRow.append(opLbl, opWrap);
    clientSec.appendChild(opRow);

    shell.appendChild(clientSec);

    // Scene Sunlight Section (GM editable, PL read-only)
    const sunSec = doc.createElement("section");
    sunSec.className = "nds-section";
    const sunTitle = doc.createElement("h3");
    sunTitle.className = "nds-section-title";
    sunTitle.textContent = dsLocalize("NYAHR_DS.Panel.SunlightSection", "Scene Directional Light");
    sunSec.appendChild(sunTitle);

    const sunEnableRow = doc.createElement("div");
    sunEnableRow.className = "nds-row";
    const sunEnableId = `${PANEL_APP_ID}-sun-enabled`;
    const sunEnableLbl = doc.createElement("label");
    sunEnableLbl.className = "nds-row-label";
    sunEnableLbl.htmlFor = sunEnableId;
    sunEnableLbl.setAttribute?.("for", sunEnableId);
    sunEnableLbl.textContent = dsLocalize("NYAHR_DS.Panel.SunEnable", "Enable Sun / Moon Light");
    const sunEnableInput = doc.createElement("input");
    sunEnableInput.id = sunEnableId;
    sunEnableInput.type = "checkbox";
    sunEnableInput.className = "nds-checkbox";
    sunEnableInput.checked = sun.enabled;
    sunEnableInput.disabled = !isGM;
    sunEnableInput.addEventListener("change", () => {
      void this.controller.setSunlight({ enabled: sunEnableInput.checked })
        .then(() => this.render({ force: true }));
    });
    sunEnableRow.append(sunEnableLbl, sunEnableInput);
    sunSec.appendChild(sunEnableRow);

    const presetRow = doc.createElement("div");
    presetRow.className = "nds-row";
    const presetId = `${PANEL_APP_ID}-sun-preset`;
    const presetLbl = doc.createElement("label");
    presetLbl.className = "nds-row-label";
    presetLbl.htmlFor = presetId;
    presetLbl.setAttribute?.("for", presetId);
    presetLbl.textContent = dsLocalize("NYAHR_DS.Panel.SunPreset", "Color Temperature");
    const presetSel = doc.createElement("select");
    presetSel.id = presetId;
    presetSel.className = "nds-select";
    presetSel.disabled = !isGM;
    for (const preset of Object.values(TEMPERATURE_PRESETS)) {
      const opt = doc.createElement("option");
      opt.value = preset.id;
      opt.textContent = dsLocalize(preset.labelKey, preset.fallbackLabel);
      if (sun.preset === preset.id) opt.selected = true;
      presetSel.appendChild(opt);
    }
    presetSel.addEventListener("change", () => {
      const chosen = TEMPERATURE_PRESETS[presetSel.value];
      if (!chosen) return;
      void this.controller.setSunlight({
        preset: chosen.id,
        tint: chosen.tint,
        azimuthDeg: chosen.azimuthDeg,
        elevationDeg: chosen.elevationDeg,
        intensity: chosen.intensity
      }).then(() => this.render({ force: true }));
    });
    presetRow.append(presetLbl, presetSel);
    sunSec.appendChild(presetRow);

    const makeSunSlider = (labelKey, fallback, field, min, max, step, unit, decimals = 0) => {
      const inputId = `${PANEL_APP_ID}-sun-${field}`;
      const formatVal = (raw) => {
        const n = Number(raw);
        const text = decimals > 0 && Number.isFinite(n) ? n.toFixed(decimals) : String(raw);
        return `${text}${unit}`;
      };
      const row = doc.createElement("div");
      row.className = "nds-row";
      const lbl = doc.createElement("label");
      lbl.className = "nds-row-label";
      lbl.htmlFor = inputId;
      lbl.setAttribute?.("for", inputId);
      lbl.textContent = dsLocalize(labelKey, fallback);
      const wrap = doc.createElement("div");
      wrap.className = "nds-range-wrap";
      const input = doc.createElement("input");
      input.id = inputId;
      input.type = "range";
      input.className = "nds-range";
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(sun[field]);
      input.disabled = !isGM;
      const val = doc.createElement("span");
      val.className = "nds-range-val";
      val.textContent = formatVal(sun[field]);
      input.addEventListener("input", () => {
        val.textContent = formatVal(input.value);
      });
      input.addEventListener("change", () => {
        void this.controller.setSunlight({ [field]: Number(input.value) });
      });
      wrap.append(input, val);
      row.append(lbl, wrap);
      return row;
    };

    sunSec.append(
      makeSunSlider("NYAHR_DS.Panel.Azimuth", "Azimuth", "azimuthDeg", 0, 359, 1, "°", 0),
      makeSunSlider("NYAHR_DS.Panel.Elevation", "Elevation", "elevationDeg", 5, 85, 1, "°", 0),
      makeSunSlider("NYAHR_DS.Panel.Intensity", "Intensity", "intensity", 0, 1, 0.05, "", 2)
    );

    if (!isGM) {
      const note = doc.createElement("div");
      note.className = "nds-row-hint";
      note.textContent = dsLocalize("NYAHR_DS.Panel.GmOnlyHint", "Scene directional light is managed by the GM.");
      sunSec.appendChild(note);
    }

    shell.appendChild(sunSec);

    // Diagnostics Strip
    const diag = doc.createElement("div");
    diag.className = "nds-diag-grid";
    const mkStat = (k, v, title = "") => {
      const cell = doc.createElement("div");
      cell.className = "nds-diag-cell";
      if (title) cell.setAttribute?.("title", title);
      const label = doc.createElement("span");
      label.textContent = k;
      const strong = doc.createElement("strong");
      strong.textContent = String(v);
      cell.append(label, strong);
      return cell;
    };
    const shadowsTitle = `${dsLocalize("NYAHR_DS.Panel.StatShadows", "Shadows")} / ${dsLocalize("NYAHR_DS.Panel.StatParticles", "Particles")}`;
    diag.append(
      mkStat(dsLocalize("NYAHR_DS.Panel.StatShadows", "Shadows"), `${stats.activeShadows}/${activeParticles}`, shadowsTitle),
      mkStat(dsLocalize("NYAHR_DS.Panel.StatTickers", "Tickers"), stats.activeTickers),
      mkStat(dsLocalize("NYAHR_DS.Panel.StatSkippedVehicles", "Vehicles"), stats.skippedVehicles),
      mkStat(dsLocalize("NYAHR_DS.Panel.StatSkippedHidden", "Hidden"), stats.skippedHidden)
    );
    shell.appendChild(diag);

    // Footer Actions
    const footer = doc.createElement("div");
    footer.className = "nds-panel-footer";
    const settingsBtn = doc.createElement("button");
    settingsBtn.type = "button";
    settingsBtn.className = "nds-btn";
    settingsBtn.textContent = dsLocalize("NYAHR_DS.Panel.OpenSettings", "Advanced Settings");
    settingsBtn.addEventListener("click", () => {
      this.controller.openSettingsPanel?.();
    });
    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "nds-btn nds-btn--primary";
    refreshBtn.textContent = dsLocalize("NYAHR_DS.Panel.Refresh", "Refresh");
    refreshBtn.addEventListener("click", () => {
      this.controller.refresh();
      void this.render({ force: true });
    });
    footer.append(settingsBtn, refreshBtn);
    shell.appendChild(footer);

    return shell;
  }

  _replaceHTML(result, content) {
    content.replaceChildren(result);
  }

  async close(options) {
    if (activePanel === this) activePanel = null;
    return super.close(options);
  }
}

export function openShadowControlPanel(controller) {
  if (!activePanel) {
    activePanel = new ShadowControlPanelApp(controller);
  }
  const instance = activePanel;
  const res = instance.render?.({ force: true });
  if (res && typeof res.then === "function") {
    res.then(() => {
      if (activePanel === instance && activePanel?.rendered) {
        activePanel.bringToFront?.();
      }
    }).catch((err) => {
      console.error(`[${MODULE_ID}] Failed to render control panel:`, err);
    });
  } else {
    instance.bringToFront?.();
  }
  return instance;
}

export function getActiveControlPanel() {
  return activePanel;
}
