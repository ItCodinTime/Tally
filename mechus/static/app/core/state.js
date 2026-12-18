// App-wide state, config and local preferences.

const params = new URLSearchParams(location.search);
export const DEMO = params.has("demo");
export const OFFLINE = params.has("offline");
export const API_ORIGIN = String((window.MECHUS_RUNTIME || {}).apiOrigin || "").replace(/\/$/, "");
export const apiUrl = (path) => API_ORIGIN && path.startsWith("/") ? API_ORIGIN + path : path;

// Preferences keep the historical "mechus." prefix so existing browsers keep their settings.
export const store = {
  get(k, d) { try { const v = localStorage.getItem("mechus." + k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { v ? localStorage.setItem("mechus." + k, v) : localStorage.removeItem("mechus." + k); } catch {} },
};

export const S = {
  status: null,   // /api/estates/status
  props: [],      // /api/estates/properties
  me: null,       // signed-in staff member, when login is enabled
  auth: null,     // /api/auth/me payload: { enabled, user }
  counts: {},     // nav badges
  route: null,
  timers: new Set(),
};

export function every(ms, fn) { const id = setInterval(fn, ms); S.timers.add(id); return id; }
export function clearTimers() { S.timers.forEach(clearInterval); S.timers.clear(); }

// The router registers itself here so views can re-render without importing it (no import cycle).
let _rerender = () => {};
export const setRerender = (fn) => { _rerender = fn; };
export const rerender = () => _rerender();
