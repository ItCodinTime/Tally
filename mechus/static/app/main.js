// Tally staff app entry point.
import { $ } from "./core/dom.js";
import { api, setUnauthorizedHandler } from "./core/api.js";
import { API_ORIGIN, DEMO, OFFLINE, S } from "./core/state.js";
import { route } from "./core/router.js";
import { loadProps, loadStatus } from "./ui/common.js";
import { renderNav } from "./ui/nav.js";
import { bindPalette } from "./ui/palette.js";
import { bindUnitDialog } from "./ui/unit-dialog.js";
import { showLogin } from "./views/login.js";

async function start() {
  await Promise.all([loadStatus(), loadProps()]);
  if (!location.hash) history.replaceState(null, "", location.pathname + location.search + "#/home");
  await route();
}

// Is a staff session required, and who is signed in?
async function loadMe() {
  try {
    S.auth = await api("/api/auth/me", { allow401: true });
    S.me = S.auth.user || null;
  } catch (e) {
    // Older servers have no /api/auth/me; a 401 there means the shared API key is required.
    S.auth = e.status === 401 ? { enabled: false, key_required: true } : { enabled: false };
    S.me = null;
  }
  return S.auth;
}

function watchOffline() {
  $("demoBadge").textContent = "live server offline · sample data";
  // Go back to the live data as soon as the server answers again.
  const check = async () => {
    try {
      // The server's address can change while this page is open, so read the current one from the site.
      let origin = API_ORIGIN;
      try { const cfg = await (await fetch("/static/js/runtime-config.js?t=" + Date.now(), { cache: "no-store" })).text(); const m = cfg.match(/"apiOrigin":"([^"]*)"/); if (m) origin = m[1].replace(/\/$/, ""); } catch {}
      const r = await fetch(origin + "/health", { cache: "no-store" });
      if (r.ok && (r.headers.get("content-type") || "").includes("json")) {
        const j = await r.json();
        if (j.service !== "mechus-vercel-ui") { const u = new URL(location.href); u.searchParams.delete("demo"); u.searchParams.delete("offline"); location.replace(u.toString()); return; }
      }
    } catch {}
    setTimeout(check, 10000);
  };
  setTimeout(check, 4000);
}

(async () => {
  bindUnitDialog();
  bindPalette();
  addEventListener("hashchange", () => route());
  if (DEMO) { $("demoBadge").hidden = false; if (OFFLINE) watchOffline(); }
  renderNav();
  // Any 401 (expired session, revoked access) brings back the sign-in screen, then reloads the page.
  setUnauthorizedHandler(() => showLogin(() => { renderNav(); start(); }));
  const auth = await loadMe();
  if ((auth.enabled && !S.me) || auth.key_required) { showLogin(() => { renderNav(); start(); }); return; }
  await start();
  setInterval(loadStatus, 30000);
})();
