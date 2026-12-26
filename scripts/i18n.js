/**
 * NYAHR Dynamic Shadows — Four-Language Localization Helper
 * Zero hardcoded CJK strings in JS; falls back cleanly to English strings.
 */

export function dsLocalize(key, fallback = "", data = null, gameRef = null) {
  const gameObj = gameRef ?? globalThis.game;
  const i18n = gameObj?.i18n;
  const rawKey = String(key ?? "");

  if (i18n && rawKey) {
    try {
      if (data && typeof i18n.format === "function") {
        const exists = typeof i18n.has === "function" ? i18n.has(rawKey) : true;
        if (exists) {
          const out = i18n.format(rawKey, data);
          if (out && out !== rawKey) return out;
        }
      } else if (typeof i18n.localize === "function") {
        const out = i18n.localize(rawKey);
        if (out && out !== rawKey) return out;
      }
    } catch (_err) {
      /* fallback below */
    }
  }

  let out = String(fallback || rawKey);
  if (data && typeof data === "object") {
    for (const [k, v] of Object.entries(data)) {
      out = out.replaceAll(`{${k}}`, String(v ?? ""));
    }
  }
  return out;
}
