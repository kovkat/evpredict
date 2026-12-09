// Page state that survives leaving the page: inputs and the last result are kept per key
// in memory and in sessionStorage (the tab only), so going back to a page shows what was there.
import { useEffect, useState } from "react";

const PREFIX = "evp.kept.";
const mem = new Map<string, unknown>();

function read<T>(key: string): { ok: true; value: T } | { ok: false } {
  if (mem.has(key)) return { ok: true, value: mem.get(key) as T };
  try {
    const s = sessionStorage.getItem(PREFIX + key);
    if (s !== null) return { ok: true, value: JSON.parse(s) as T };
  } catch { /* storage unavailable */ }
  return { ok: false };
}

/** useState that keeps its value between visits to a page; `override`, when given, wins (e.g. a value from the URL) */
export function useKept<T>(key: string, init: T | (() => T), override?: T) {
  const [value, setValue] = useState<T>(() => {
    if (override !== undefined) return override;
    const r = read<T>(key);
    if (r.ok) return r.value;
    return typeof init === "function" ? (init as () => T)() : init;
  });
  useEffect(() => {
    mem.set(key, value);
    try { sessionStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* full or unavailable: memory still keeps it */ }
  }, [key, value]);
  return [value, setValue] as const;
}

/** Forget kept page state (on logout or account change) */
export function clearKept() {
  mem.clear();
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(PREFIX)) sessionStorage.removeItem(k);
  } catch { /* storage unavailable */ }
}

/** Scroll position per page path, restored when the page is opened again */
const scrolls = new Map<string, number>();
export const saveScroll = (path: string) => scrolls.set(path, window.scrollY);
export const keptScroll = (path: string) => scrolls.get(path);
