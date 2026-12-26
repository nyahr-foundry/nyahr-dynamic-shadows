/**
 * NYAHR Dynamic Shadows — Token Ecosystem Filter & Multi-Player Anti-Spoiler Guard
 *
 * Enforces:
 * 1. Zero-instantiation actor resolution (`resolveActorNonInstantiating`) so unlinked
 *    NPC `TokenDocument#actor` lazy getters are NEVER triggered during visibility/filter passes.
 * 2. Cheap zero-actor pre-filtering first (`destroyed` -> `wrong-level` -> non-GM hidden/alpha/
 *    statuses -> doc/delta/token auxiliary flags -> actor-level flags/conditions last).
 * 3. Auxiliary sub-token exclusion (`isTurretSubToken`, `isTerrainTargetToken`,
 *    `isCeilingTargetToken`, `isWallTarget`, `unitCategory === "turret-subactor"`).
 * 4. Vehicle self-shadow deduplication (`nyahr-vehicles-mechs` `isVehicleOrMech` +
 *    `enableVehicleShadows !== false`, overridable via client setting).
 * 5. Strict non-GM anti-spoiler isolation: hidden tokens, fog-occluded tokens
 *    (`token.visible === false`), and tokens on inactive levels receive ZERO shadows
 *    and ZERO sprite allocations.
 */

import {
  AUXILIARY_FLAG_NAMES,
  SPELL_WALLS_MODULE_ID,
  TACTICAL_TERRAIN_MODULE_ID,
  VEHICLES_MECHS_MODULE_ID
} from "../constants.js";

const MIN_VISIBLE_ALPHA = 0.05;

function readOwnDataProp(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (desc && typeof desc.get !== "function" && "value" in desc) {
    return desc.value;
  }
  return undefined;
}

function isAccessorProperty(obj, key) {
  let cur = obj;
  while (cur && cur !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(cur, key);
    if (desc) {
      return typeof desc.get === "function" || typeof desc.set === "function";
    }
    cur = Object.getPrototypeOf(cur);
  }
  return false;
}

/**
 * Resolves an Actor reference for a Token or TokenDocument WITHOUT triggering Foundry's
 * lazy synthetic Actor instantiation on unlinked NPC tokens (`doc.actorLink === false`).
 *
 * Resolution priority:
 *   1. Own non-getter data property `actor` on token or document (supports mocks & cached refs).
 *   2. Non-instantiating `doc.baseActor`.
 *   3. `game.actors.get(doc.actorId)` lookup.
 *   4. Inherited non-getter `doc.actor` / `token.actor` ONLY when `doc.actorLink !== false`.
 */
export function resolveActorNonInstantiating(tokenOrDoc, gameRef = globalThis.game) {
  if (!tokenOrDoc || typeof tokenOrDoc !== "object") return null;
  const doc = tokenOrDoc.document ?? tokenOrDoc;

  const ownTokActor = readOwnDataProp(tokenOrDoc, "actor");
  if (ownTokActor && typeof ownTokActor === "object") return ownTokActor;
  if (doc !== tokenOrDoc) {
    const ownDocActor = readOwnDataProp(doc, "actor");
    if (ownDocActor && typeof ownDocActor === "object") return ownDocActor;
  }

  if (doc && typeof doc === "object" && "baseActor" in doc) {
    try {
      const base = doc.baseActor;
      if (base && typeof base === "object") return base;
    } catch (_err) {
      /* ignore */
    }
  }

  const actorId = typeof doc?.actorId === "string" && doc.actorId.length > 0
    ? doc.actorId
    : (typeof tokenOrDoc?.actorId === "string" && tokenOrDoc.actorId.length > 0 ? tokenOrDoc.actorId : null);
  if (actorId && typeof gameRef?.actors?.get === "function") {
    try {
      const fromCollection = gameRef.actors.get(actorId);
      if (fromCollection && typeof fromCollection === "object") return fromCollection;
    } catch (_err) {
      /* ignore */
    }
  }

  if (doc?.actorLink !== false) {
    if (doc && !isAccessorProperty(doc, "actor")) {
      const inheritedDocActor = doc.actor;
      if (inheritedDocActor && typeof inheritedDocActor === "object") return inheritedDocActor;
    }
    if (tokenOrDoc !== doc && !isAccessorProperty(tokenOrDoc, "actor")) {
      const inheritedTokActor = tokenOrDoc.actor;
      if (inheritedTokActor && typeof inheritedTokActor === "object") return inheritedTokActor;
    }
  }

  return null;
}

function pushFlagScopes(scopes, flagsObj) {
  if (!flagsObj || typeof flagsObj !== "object") return;
  scopes.push(flagsObj);
  if (flagsObj[VEHICLES_MECHS_MODULE_ID] && typeof flagsObj[VEHICLES_MECHS_MODULE_ID] === "object") {
    scopes.push(flagsObj[VEHICLES_MECHS_MODULE_ID]);
  }
  if (flagsObj[TACTICAL_TERRAIN_MODULE_ID] && typeof flagsObj[TACTICAL_TERRAIN_MODULE_ID] === "object") {
    scopes.push(flagsObj[TACTICAL_TERRAIN_MODULE_ID]);
  }
  if (flagsObj[SPELL_WALLS_MODULE_ID] && typeof flagsObj[SPELL_WALLS_MODULE_ID] === "object") {
    scopes.push(flagsObj[SPELL_WALLS_MODULE_ID]);
  }
}

function collectDocFlagScopes(tokenOrDoc, doc) {
  const scopes = [];
  if (!tokenOrDoc || typeof tokenOrDoc !== "object") return scopes;
  pushFlagScopes(scopes, doc?.flags);
  pushFlagScopes(scopes, doc?.delta?.flags);
  if (tokenOrDoc !== doc) pushFlagScopes(scopes, tokenOrDoc.flags);
  return scopes;
}

function collectActorFlagScopes(actor) {
  const scopes = [];
  if (!actor || typeof actor !== "object") return scopes;
  pushFlagScopes(scopes, actor.flags);
  pushFlagScopes(scopes, actor.prototypeToken?.flags);
  return scopes;
}

function scopesMatchAuxiliary(scopes) {
  for (let i = 0; i < scopes.length; i += 1) {
    const scope = scopes[i];
    for (let j = 0; j < AUXILIARY_FLAG_NAMES.length; j += 1) {
      if (scope[AUXILIARY_FLAG_NAMES[j]] === true) return true;
    }
    if (scope.unitCategory === "turret-subactor") return true;
    if (scope.isTerrainObject === true && scope.isDestructibleWall === true) return true;
  }
  return false;
}

function isAuxiliaryFromDoc(tokenOrDoc, doc) {
  if (tokenOrDoc.isTurretSubToken === true) return true;
  if (tokenOrDoc.isTerrainTargetToken === true) return true;
  if (tokenOrDoc.isCeilingTargetToken === true) return true;
  if (tokenOrDoc.isWallTarget === true) return true;
  return scopesMatchAuxiliary(collectDocFlagScopes(tokenOrDoc, doc));
}

function isAuxiliaryFromActor(actor) {
  if (!actor) return false;
  return scopesMatchAuxiliary(collectActorFlagScopes(actor));
}

/**
 * Resolve Foundry v14 level identifier or null when scene is single-level.
 */
export function resolveLevelId(obj) {
  if (!obj || typeof obj !== "object") return null;
  const doc = obj.document ?? obj;
  const id = doc.levelId ?? doc.level ?? obj.levelId ?? obj.level ?? null;
  if (typeof id === "string" && id.length > 0) return id;
  if (id && typeof id === "object" && typeof id.id === "string" && id.id.length > 0) {
    return id.id;
  }
  return null;
}

/**
 * Checks whether an object/document belongs to the active Foundry v14 level.
 * Supports `levels` (Set<string> / Array<string>) as well as single `level` / `levelId`.
 * Returns true when no level restriction is declared on the object.
 */
export function matchesActiveLevel(obj, activeLevelId) {
  if (!activeLevelId) return true;
  if (!obj || typeof obj !== "object") return true;
  const doc = obj.document ?? obj;

  const levelsField = (doc.levels instanceof Set && doc.levels.size > 0)
    || (Array.isArray(doc.levels) && doc.levels.length > 0)
    ? doc.levels
    : obj.levels;
  if (levelsField instanceof Set && levelsField.size > 0) {
    return levelsField.has(activeLevelId);
  }
  if (Array.isArray(levelsField) && levelsField.length > 0) {
    return levelsField.includes(activeLevelId);
  }

  const levelId = resolveLevelId(obj);
  if (levelId) return levelId === activeLevelId;
  return true;
}

/**
 * Returns true when a token is an auxiliary/proxy sub-token that must never cast shadows.
 * Checks doc/delta/token flags first; only falls back to non-instantiating actor flags when needed.
 */
export function isAuxiliarySubToken(tokenOrDoc, gameRef = globalThis.game) {
  if (!tokenOrDoc || typeof tokenOrDoc !== "object") return false;
  const doc = tokenOrDoc.document ?? tokenOrDoc;
  if (isAuxiliaryFromDoc(tokenOrDoc, doc)) return true;
  const actor = resolveActorNonInstantiating(tokenOrDoc, gameRef);
  return isAuxiliaryFromActor(actor);
}

function isVehicleFromDoc(tokenOrDoc, doc) {
  if (doc?.flags?.[VEHICLES_MECHS_MODULE_ID]?.isVehicleOrMech === true) return true;
  if (doc?.delta?.flags?.[VEHICLES_MECHS_MODULE_ID]?.isVehicleOrMech === true) return true;
  if (tokenOrDoc?.flags?.[VEHICLES_MECHS_MODULE_ID]?.isVehicleOrMech === true) return true;
  return false;
}

/**
 * Returns true when the token is a `nyahr-vehicles-mechs` vehicle/mech actor.
 * Uses zero-instantiation actor resolution to avoid triggering unlinked NPC getters.
 */
export function isVehicleOrMechToken(tokenOrDoc, {
  resolvedActor = undefined,
  gameRef = globalThis.game
} = {}) {
  if (!tokenOrDoc || typeof tokenOrDoc !== "object") return false;
  const doc = tokenOrDoc.document ?? tokenOrDoc;
  if (isVehicleFromDoc(tokenOrDoc, doc)) return true;

  const actor = resolvedActor !== undefined
    ? resolvedActor
    : resolveActorNonInstantiating(tokenOrDoc, gameRef);
  return actor?.flags?.[VEHICLES_MECHS_MODULE_ID]?.isVehicleOrMech === true;
}

/**
 * Reads `nyahr-vehicles-mechs` `enableVehicleShadows` setting safely without hard dependency.
 */
export function isVehicleSelfShadowModuleEnabled(gameRef = globalThis.game) {
  const vmMod = gameRef?.modules?.get?.(VEHICLES_MECHS_MODULE_ID);
  if (!vmMod?.active) return false;

  if (typeof gameRef?.settings?.get !== "function") return true;
  try {
    const val = gameRef.settings.get(VEHICLES_MECHS_MODULE_ID, "enableVehicleShadows");
    return val !== false;
  } catch (_err) {
    // Setting absent or unreadable; fail-safe to true when module is active
    return true;
  }
}

function isPerVehicleShadowDisabled(tokenOrDoc, {
  resolvedActor = undefined,
  gameRef = globalThis.game
} = {}) {
  const doc = tokenOrDoc?.document ?? tokenOrDoc;
  const docLoco = doc?.flags?.[VEHICLES_MECHS_MODULE_ID]?.locomotionProfile;
  const deltaLoco = doc?.delta?.flags?.[VEHICLES_MECHS_MODULE_ID]?.locomotionProfile;
  const tokenLoco = tokenOrDoc?.flags?.[VEHICLES_MECHS_MODULE_ID]?.locomotionProfile;
  const actor = resolvedActor !== undefined
    ? resolvedActor
    : resolveActorNonInstantiating(tokenOrDoc, gameRef);
  const actorLoco = actor?.flags?.[VEHICLES_MECHS_MODULE_ID]?.locomotionProfile;
  const merged = {
    ...(actorLoco && typeof actorLoco === "object" ? actorLoco : {}),
    ...(docLoco && typeof docLoco === "object" ? docLoco : {}),
    ...(deltaLoco && typeof deltaLoco === "object" ? deltaLoco : {}),
    ...(tokenLoco && typeof tokenLoco === "object" ? tokenLoco : {})
  };
  return merged.shadowEnabled === false;
}

/**
 * Returns true when a token should be skipped to prevent double-shadow darkening
 * against `nyahr-vehicles-mechs` built-in vehicle shadows.
 */
export function shouldSkipVehicleSelfShadow(tokenOrDoc, {
  skipSelfShadowedVehicles = true,
  vehicleShadowsActive = null,
  gameRef = globalThis.game,
  resolvedActor = undefined
} = {}) {
  if (!skipSelfShadowedVehicles) return false;
  const active = typeof vehicleShadowsActive === "boolean"
    ? vehicleShadowsActive
    : isVehicleSelfShadowModuleEnabled(gameRef);
  if (!active) return false;

  const actor = resolvedActor !== undefined
    ? resolvedActor
    : resolveActorNonInstantiating(tokenOrDoc, gameRef);
  if (!isVehicleOrMechToken(tokenOrDoc, { resolvedActor: actor, gameRef })) return false;
  if (isPerVehicleShadowDisabled(tokenOrDoc, { resolvedActor: actor, gameRef })) return false;
  return true;
}

function statusCollectionHas(collection, statusId) {
  if (!collection) return false;
  if (typeof collection.has === "function") return Boolean(collection.has(statusId));
  if (Array.isArray(collection)) return collection.includes(statusId);
  return false;
}

function hasCheapInvisibleStatus(tokenOrDoc, doc) {
  if (statusCollectionHas(tokenOrDoc?.statuses, "invisible")) return true;
  if (statusCollectionHas(doc?.statuses, "invisible")) return true;
  // Only invoke own mock `hasStatusEffect` or linked token method so Foundry's
  // prototype `TokenDocument#hasStatusEffect` cannot trigger unlinked `this.actor`
  const ownHasStatus = readOwnDataProp(tokenOrDoc, "hasStatusEffect");
  if (typeof ownHasStatus === "function") {
    try {
      if (ownHasStatus.call(tokenOrDoc, "invisible") === true) return true;
    } catch (_err) {
      /* ignore */
    }
  } else if (doc?.actorLink !== false && typeof tokenOrDoc?.hasStatusEffect === "function") {
    try {
      if (tokenOrDoc.hasStatusEffect("invisible") === true) return true;
    } catch (_err) {
      /* ignore */
    }
  }
  return false;
}

function hasActorInvisibleCondition(actor) {
  if (!actor || typeof actor !== "object") return false;
  if (statusCollectionHas(actor.statuses, "invisible")) return true;
  if (typeof actor.hasCondition === "function") {
    try {
      if (actor.hasCondition("invisible") === true) return true;
    } catch (_err) {
      /* ignore */
    }
  }
  if (statusCollectionHas(actor.conditions, "invisible")) return true;
  if (Array.isArray(actor.itemTypes?.condition)) {
    for (let i = 0; i < actor.itemTypes.condition.length; i += 1) {
      if (actor.itemTypes.condition[i]?.slug === "invisible") return true;
    }
  }
  const effects = actor.effects;
  if (effects && typeof effects[Symbol.iterator] === "function") {
    for (const effect of effects) {
      if (effect && !effect.disabled && statusCollectionHas(effect.statuses, "invisible")) {
        return true;
      }
    }
  }
  return false;
}

function isTokenHiddenCheap(tokenOrDoc, doc) {
  if (doc.hidden === true || tokenOrDoc.hidden === true) return true;
  if (tokenOrDoc.visible === false) return true;
  if (tokenOrDoc.isVisible === false) return true;
  if (tokenOrDoc.renderable === false) return true;
  if (tokenOrDoc.destroyed === true) return true;
  if (tokenOrDoc.detectionFilter) return true;
  if (tokenOrDoc.mesh?.visible === false) return true;

  const tokenAlpha = tokenOrDoc.alpha;
  if (typeof tokenAlpha === "number" && Number.isFinite(tokenAlpha) && tokenAlpha <= MIN_VISIBLE_ALPHA) {
    return true;
  }
  const meshAlpha = tokenOrDoc.mesh?.alpha;
  if (typeof meshAlpha === "number" && Number.isFinite(meshAlpha) && meshAlpha <= MIN_VISIBLE_ALPHA) {
    return true;
  }
  const docAlpha = doc.alpha;
  if (typeof docAlpha === "number" && Number.isFinite(docAlpha) && docAlpha <= MIN_VISIBLE_ALPHA) {
    return true;
  }
  if (hasCheapInvisibleStatus(tokenOrDoc, doc)) return true;

  return false;
}

/**
 * Strictly determines whether a token must be concealed (zero shadows, zero sprites)
 * for the current viewer to prevent fog-of-war / stealth spoilers.
 */
export function isTokenHiddenFromViewer(tokenOrDoc, {
  isGM = false,
  activeLevelId = null,
  allowCrossLevel = false,
  gameRef = globalThis.game,
  resolvedActor = undefined
} = {}) {
  if (!tokenOrDoc || typeof tokenOrDoc !== "object") return true;
  const doc = tokenOrDoc.document ?? tokenOrDoc;

  if (!allowCrossLevel && activeLevelId && !matchesActiveLevel(tokenOrDoc, activeLevelId)) {
    return true;
  }

  if (isGM) {
    return false;
  }

  // Non-GM anti-spoiler invariants (fail-closed, zero-actor checks first)
  if (isTokenHiddenCheap(tokenOrDoc, doc)) return true;

  const actor = resolvedActor !== undefined
    ? resolvedActor
    : resolveActorNonInstantiating(tokenOrDoc, gameRef);
  if (hasActorInvisibleCondition(actor)) return true;

  return false;
}

/**
 * Evaluates full eligibility of a scene Token for dynamic shadow projection.
 * Strictly orders zero-actor cheap filters ahead of non-instantiating actor checks.
 *
 * @returns {{ eligible: boolean, reason: string }}
 */
export function evaluateTokenEligibility(tokenOrDoc, options = {}) {
  // 1. Destroyed / invalid guard (zero-actor)
  if (!tokenOrDoc || typeof tokenOrDoc !== "object" || tokenOrDoc.destroyed === true) {
    return { eligible: false, reason: "invalid" };
  }

  const doc = tokenOrDoc.document ?? tokenOrDoc;
  const isGM = Boolean(options.isGM);
  const activeLevelId = options.activeLevelId ?? null;
  const allowCrossLevel = Boolean(options.allowCrossLevel);
  const gameRef = options.gameRef ?? globalThis.game;

  // 2. Active level isolation (zero-actor)
  if (!allowCrossLevel && activeLevelId && !matchesActiveLevel(tokenOrDoc, activeLevelId)) {
    return { eligible: false, reason: "wrong-level" };
  }

  // 3. Cheap non-GM visibility / alpha / detectionFilter / token & doc statuses (zero-actor)
  if (!isGM && isTokenHiddenCheap(tokenOrDoc, doc)) {
    return { eligible: false, reason: "hidden-spoiler" };
  }

  // 4. Cheap doc / delta / token auxiliary sub-token flags (zero-actor)
  if (isAuxiliaryFromDoc(tokenOrDoc, doc)) {
    return { eligible: false, reason: "auxiliary" };
  }

  // 5. Cheap doc / delta / token vehicle self-shadow check (zero-actor when locomotionProfile is doc-level)
  const skipVehicles = options.skipSelfShadowedVehicles !== false;
  const vehicleActive = skipVehicles
    ? (typeof options.vehicleShadowsActive === "boolean"
        ? options.vehicleShadowsActive
        : isVehicleSelfShadowModuleEnabled(gameRef))
    : false;
  const docIsVehicle = vehicleActive && isVehicleFromDoc(tokenOrDoc, doc);

  // 6. Actor-level checks (non-instantiating, executed ONLY for surviving visible same-level tokens)
  const actor = resolveActorNonInstantiating(tokenOrDoc, gameRef);

  if (isAuxiliaryFromActor(actor)) {
    return { eligible: false, reason: "auxiliary" };
  }

  if (!isGM && hasActorInvisibleCondition(actor)) {
    return { eligible: false, reason: "hidden-spoiler" };
  }

  if (vehicleActive && (docIsVehicle || isVehicleOrMechToken(tokenOrDoc, { resolvedActor: actor, gameRef }))) {
    if (!isPerVehicleShadowDisabled(tokenOrDoc, { resolvedActor: actor, gameRef })) {
      return { eligible: false, reason: "vehicle-self-shadow" };
    }
  }

  return { eligible: true, reason: "ok" };
}
