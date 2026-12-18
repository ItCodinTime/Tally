// HTTP client for the Tally API. Sends the staff session cookie (and the legacy API key when one is saved).
import { el } from "./dom.js";
import { toast } from "./toast.js";
import { API_ORIGIN, DEMO, apiUrl, store } from "./state.js";
import { demoApi, demoAsset } from "./demo.js";

function headers(extra = {}) {
  // X-Tally-Request marks a request as coming from this app. The server requires it on
  // cookie-authenticated writes, which a cross-site form cannot forge (CSRF protection).
  const h = { Accept: "application/json", "X-Tally-Request": "1", ...extra };
  const key = store.get("key", "");
  if (key) h["X-API-Key"] = key;
  return h;
}
const credentials = API_ORIGIN ? "include" : "same-origin";

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

function goDemo(offline) {
  const url = new URL(location.href);
  url.searchParams.set("demo", "1");
  if (offline) url.searchParams.set("offline", "1");
  location.replace(url.toString());
  return new Promise(() => {});
}

export async function api(path, opts = {}) {
  if (DEMO) return demoApi(path, opts);
  const init = { method: opts.method || "GET", headers: headers(), credentials };
  if (opts.form) init.body = opts.form;
  else if (opts.body !== undefined) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(opts.body); }
  let res;
  // A tunnel or network blip lasts a second or two: retry reads before giving up.
  // Writes (POST etc.) are tried once so nothing is sent twice.
  const tries = init.method === "GET" ? 4 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try { res = await fetch(apiUrl(path), init); if (res.status < 502 || res.status > 504 || attempt >= tries) break; }
    catch {
      if (attempt >= tries) {
        // Hosted site and the live server is offline: show the sample data with a clear notice
        // instead of a dead page. Only for page loads (reads), never after an action.
        const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
        if (!local && init.method === "GET") return goDemo(true);
        throw new Error("Can't reach the Tally server");
      }
    }
    await new Promise((r) => setTimeout(r, 900 * attempt));
  }
  let data = {};
  try { data = await res.json(); } catch {}
  // Hosted without a backend (no MECHUS_API_ORIGIN set): show the sample data instead of an error.
  if (data.code === "backend_not_configured") return goDemo(false);
  if (res.status === 401 && !opts.allow401) onUnauthorized();
  if (!res.ok || data.success === false) {
    const e = new Error(res.status === 401 ? (data.message || "Please sign in") : (data.error || data.message || `HTTP ${res.status}`));
    e.code = data.code; e.status = res.status; e.data = data; throw e;
  }
  return data;
}

export function uploadFile(iid, file, onProgress) {
  if (DEMO) return new Promise((r) => { let p = 0; const t = setInterval(() => { p += 0.2; onProgress(Math.min(1, p)); if (p >= 1) { clearInterval(t); r({}); } }, 120); });
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", apiUrl(`/api/estates/inspections/${iid}/media`));
    xhr.withCredentials = credentials === "include";
    for (const [k, v] of Object.entries(headers())) if (k !== "Accept") xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => { let d = {}; try { d = JSON.parse(xhr.responseText); } catch {} xhr.status < 300 && d.success !== false ? resolve(d) : reject(new Error(d.error || `Upload failed (${xhr.status})`)); };
    xhr.onerror = () => reject(new Error("Upload failed (network)"));
    const fd = new FormData(); fd.append("files", file); xhr.send(fd);
  });
}

// A plain <a href> cannot send auth headers, so protected downloads are fetched and saved as a blob.
export async function downloadProtected(path, fallbackName) {
  const res = await fetch(apiUrl(path), { headers: headers(), credentials });
  if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || err.message || `Download failed (${res.status})`); }
  const blob = await res.blob();
  const match = /filename="?([^";]+)"?/.exec(res.headers.get("Content-Disposition") || "");
  const link = el("a", { href: URL.createObjectURL(blob), download: match ? match[1] : fallbackName });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

export const assetUrl = (token, kind, name) => DEMO ? demoAsset(name) : apiUrl(`/api/estates/public/${token}/asset/${kind}/${encodeURIComponent(name)}`);
export const thumbUrl = (thumb) => DEMO ? demoAsset(thumb) : apiUrl(thumb);

// Chert (iMessage) is optional; explain how to connect it instead of showing a raw error.
export const chertGuard = (e) => {
  if (e.code === "chert_not_configured") { toast("Connect Chert first: add its keys to the server environment (see Settings)", "info"); return true; }
  return false;
};
