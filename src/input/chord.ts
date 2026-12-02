/**
 * The chords the default key map is written in: accelerator strings (`"CmdOrCtrl+Shift+Z"`),
 * `CmdOrCtrl` being ⌘ on a Mac and Ctrl elsewhere. Only what {@link DrawingKeys} needs to read
 * its own defaults; a surface with a key map of its own resolves keys itself
 * ({@link DrawingKeysOptions.resolve}).
 */

export type Platform = "mac" | "other";

export function detectPlatform(): Platform {
  if (typeof navigator === "undefined") return "other";
  const s = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  return /mac|iphone|ipad|ipod/i.test(s) ? "mac" : "other";
}

/** Whether the platform's primary modifier is down: ⌘ on a Mac, Ctrl elsewhere. */
export function cmdOrCtrlHeld(
  e: { metaKey: boolean; ctrlKey: boolean },
  platform: Platform = detectPlatform(),
): boolean {
  return platform === "mac" ? e.metaKey : e.ctrlKey;
}

/** Keys named by their place on the keyboard, since Shift over them prints something else. */
const POSITIONAL: Record<string, string> = { "[": "BracketLeft", "]": "BracketRight", "`": "Backquote" };

function normalize(key: string): string {
  return key.length === 1 ? key.toUpperCase() : key;
}

/** True when a keydown is `chord` on this platform. */
export function matchChord(e: KeyboardEvent, chord: string, platform: Platform = detectPlatform()): boolean {
  const parts = chord.split("+");
  const key = parts.pop();
  if (!key) return false;
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  const primary = mods.has("cmdorctrl");
  const ctrl = mods.has("ctrl") || (primary && platform !== "mac");
  const meta = mods.has("cmd") || (primary && platform === "mac");
  const alt = mods.has("alt");
  const code = POSITIONAL[key];
  // Option turns a letter into another character on a Mac, so a letter under Alt is its key.
  const letter = alt && /^[A-Z]$/.test(key) && e.code === `Key${key}`;
  const keyMatches = code !== undefined ? e.code === code : letter || normalize(e.key) === key;
  return (
    e.ctrlKey === ctrl &&
    e.metaKey === meta &&
    e.altKey === alt &&
    e.shiftKey === mods.has("shift") &&
    keyMatches
  );
}
