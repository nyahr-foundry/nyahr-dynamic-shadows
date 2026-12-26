/**
 * NYAHR Dynamic Shadows — Fail-Closed Multi-Player Socket Synchronization
 *
 * Security invariants:
 * - Strictly trusts Foundry's server-authenticated 2nd argument `authenticatedUserId`.
 * - NEVER reads or trusts `payload.senderId` / `payload.userId`.
 * - Only GM-authenticated broadcasts may mutate scene sunlight or trigger forced refresh.
 */

import {
  FLAG_SCOPE,
  SOCKET_CHANNEL,
  SUNLIGHT_FLAG_KEY,
  normalizeSunlightConfig
} from "../constants.js";

let boundSocketRef = null;
let boundHandler = null;
const rejectedStats = {
  unauthorized: 0,
  malformed: 0,
  accepted: 0
};

function isAuthenticatedGM(authenticatedUserId, gameRef = globalThis.game) {
  if (!authenticatedUserId || typeof authenticatedUserId !== "string") return false;
  const users = gameRef?.users;
  if (!users) return false;
  const user = typeof users.get === "function"
    ? users.get(authenticatedUserId)
    : users[authenticatedUserId];
  return Boolean(user?.isGM === true);
}

/**
 * Pure handler exposed for direct testing and socket registration.
 * Strictly ignores any `senderId` or `userId` inside `payload`.
 */
export function handleShadowSocketMessage(payload, authenticatedUserId, {
  gameRef = globalThis.game,
  onSunlightUpdated = null,
  onForceRefresh = null
} = {}) {
  if (!payload || typeof payload !== "object" || typeof payload.action !== "string") {
    rejectedStats.malformed += 1;
    return { ok: false, reason: "malformed" };
  }

  // FAIL-CLOSED: authenticate solely via Foundry server-injected 2nd parameter
  if (!isAuthenticatedGM(authenticatedUserId, gameRef)) {
    rejectedStats.unauthorized += 1;
    return { ok: false, reason: "unauthorized" };
  }

  if (payload.action === "sunlightUpdated") {
    const sceneId = typeof payload.sceneId === "string" ? payload.sceneId : "";
    const sunlight = normalizeSunlightConfig(payload.sunlight);
    rejectedStats.accepted += 1;
    if (typeof onSunlightUpdated === "function") {
      onSunlightUpdated(sceneId, sunlight);
    }
    return { ok: true, action: "sunlightUpdated", sceneId, sunlight };
  }

  if (payload.action === "forceRefresh") {
    rejectedStats.accepted += 1;
    if (typeof onForceRefresh === "function") {
      onForceRefresh();
    }
    return { ok: true, action: "forceRefresh" };
  }

  rejectedStats.malformed += 1;
  return { ok: false, reason: "unknown-action" };
}

export function registerShadowSocketListener({
  gameRef = globalThis.game,
  onSunlightUpdated = null,
  onForceRefresh = null
} = {}) {
  const socket = gameRef?.socket;
  if (!socket || typeof socket.on !== "function") return false;
  if (boundSocketRef === socket && boundHandler) return true;

  unregisterShadowSocketListener();
  boundHandler = (payload, authenticatedUserId) => {
    handleShadowSocketMessage(payload, authenticatedUserId, {
      gameRef,
      onSunlightUpdated,
      onForceRefresh
    });
  };
  socket.on(SOCKET_CHANNEL, boundHandler);
  boundSocketRef = socket;
  return true;
}

export function unregisterShadowSocketListener() {
  if (boundSocketRef && boundHandler && typeof boundSocketRef.off === "function") {
    try {
      boundSocketRef.off(SOCKET_CHANNEL, boundHandler);
    } catch (_err) {
      /* ignore */
    }
  }
  boundSocketRef = null;
  boundHandler = null;
}

/**
 * Broadcasts validated sunlight update (GM-only).
 */
export function broadcastSunlightUpdate(sceneId, sunlight, gameRef = globalThis.game) {
  if (!gameRef?.user?.isGM) return false;
  const socket = gameRef?.socket;
  if (!socket || typeof socket.emit !== "function") return false;
  const normalized = normalizeSunlightConfig(sunlight);
  socket.emit(SOCKET_CHANNEL, {
    action: "sunlightUpdated",
    sceneId: String(sceneId ?? ""),
    sunlight: normalized
  });
  return true;
}

/**
 * Persists directional sunlight configuration onto Scene flags (GM-only) and broadcasts.
 */
export async function persistSceneSunlight(sceneDoc, rawPatch, {
  gameRef = globalThis.game,
  currentConfig = null
} = {}) {
  if (!gameRef?.user?.isGM) {
    return { ok: false, reason: "gm-required" };
  }
  if (!sceneDoc || typeof sceneDoc.setFlag !== "function") {
    return { ok: false, reason: "no-scene" };
  }
  const merged = normalizeSunlightConfig(
    rawPatch,
    currentConfig ? normalizeSunlightConfig(currentConfig) : undefined
  );
  await sceneDoc.setFlag(FLAG_SCOPE, SUNLIGHT_FLAG_KEY, merged);
  broadcastSunlightUpdate(sceneDoc.id, merged, gameRef);
  return { ok: true, sunlight: merged };
}

export function getSocketStats() {
  return { ...rejectedStats };
}

export function resetSocketStats() {
  rejectedStats.unauthorized = 0;
  rejectedStats.malformed = 0;
  rejectedStats.accepted = 0;
}
