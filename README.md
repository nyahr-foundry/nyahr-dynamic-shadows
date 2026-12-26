# NYAHR Dynamic Shadows

> Renders realistic multi-particle token shadows cast by Foundry ambient point lights, directional scene sunlight, and optional linear light beams inside a single batched `PIXI.ParticleContainer` (1 draw call) with zero static idle overhead and strict anti-spoiler protection.

- **Module ID**: `nyahr-dynamic-shadows`
- **Version**: `1.1.0`
- **Foundry VTT Compatibility**: v13 – v14 (verified on `14.371`)
- **Game Systems**: Pathfinder 2e (8.0+) / Starfinder 2e (Foundry VTT v13 / v14)
- **License**: MIT (`Copyright (c) 2026 NYAHR Foundry Team`)

## Features

- **1-Draw-Call Multi-Particle Batching**: Uses a single `PIXI.ParticleContainer` with procedural 128x128 soft-edge shadow textures, Contact AO grounding, and umbra/penumbra shadow expansion.
- **Top-K Light Solver & Live Light Preview**: Evaluates the strongest 1-3 nearby point lights per token, responds live while dragging or previewing `AmbientLight` cones, and blends complementary color temperatures.
- **Scene Directional Sunlight Panel (ApplicationV2)**: GMs configure sun azimuth, elevation angle, shadow softness, and time-of-day presets per scene with fail-closed socket synchronization.
- **Linear Light & Elevation Clipping**: Soft-integrates with `nyahr-linear-lights` beams and respects Foundry wall/elevation boundaries to prevent shadows from bleeding across floors or walls.
- **Strict Player Anti-Spoiler Guard**: Hidden, invisible, undetected, or off-level tokens allocate zero shadow particles on non-GM clients and sanitize diagnostic counters.
- **0.00 ms Static Idle Overhead**: Detaches the PIXI ticker whenever the scene is static; `low` and `medium` tiers never attach a continuous ticker.

## Installation

### Foundry VTT Manifest URL (Recommended)

1. Open Foundry VTT and go to **Add-on Modules -> Install Module**.
2. Paste the following Manifest URL into the **Manifest URL** field and click **Install**:

```text
https://github.com/nyahr-foundry/nyahr-dynamic-shadows/releases/latest/download/module.json
```

3. Launch your World, open **Manage Modules**, and enable **NYAHR Dynamic Shadows**.

## Compatibility

- **Foundry VTT**: Minimum `v13`, Verified `v14.371`, Maximum `v14`
- **Systems**: Pathfinder 2e (8.0+) / Starfinder 2e (Foundry VTT v13 / v14)
- **Optional Modules**: `nyahr-hub`, `nyahr-linear-lights`
- **Languages**: English (`en`), Simplified Chinese (`zh-Hans`, `zh-CN`, `cn`)

## Usage & API

- Toggle dynamic shadows or open the **Sunlight & Shadow Panel** from the left scene lighting controls.
- Adjust client quality tier (`Off`, `Low`, `Medium`, `High`) and particle density in **Module Settings -> NYAHR Dynamic Shadows**.
- Programmatic API: `game.modules.get("nyahr-dynamic-shadows").api` (aliased at `globalThis.nyahrDynamicShadows`) exposes `openPanel`, `openSettingsPanel`, `toggleShadows`, `setQualityTier`, `setSunlight`, `getSunlight`, `refresh`, `getStats`, and `mcp.healthCheck()`.

## NYAHR Foundry Ecosystem

Part of the open-source [**NYAHR Foundry**](https://github.com/nyahr-foundry) module collection. Install [**NYAHR Module Hub**](https://github.com/nyahr-foundry/nyahr-hub) for unified discovery, aggregated cross-module settings search, one-click quality presets, health diagnostics, and online update checks.

## Support & Issues

Report bugs or feature requests on [GitHub Issues](https://github.com/nyahr-foundry/nyahr-dynamic-shadows/issues).

## License

Released under the [MIT License](https://github.com/nyahr-foundry/nyahr-dynamic-shadows/blob/main/LICENSE).
