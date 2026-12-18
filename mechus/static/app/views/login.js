// Staff sign-in. Shown instead of the app when the server requires a session.
import { $, el, icon, rc } from "../core/dom.js";
import { api } from "../core/api.js";
import { busy, toast } from "../core/toast.js";
import { S, store } from "../core/state.js";

let showing = false;

export function showLogin(onDone) {
  if (showing) return;
  showing = true;
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  const bar = document.getElementById("bulkbar"); if (bar) bar.remove();
  $("shell").hidden = true;
  const root = $("login");
  root.hidden = false;
  const staffEnabled = !S.auth || S.auth.enabled !== false;
  const email = el("input", { class: "input", type: "email", name: "email", autocomplete: "username", required: "", placeholder: "you@company.com" });
  const password = el("input", { class: "input", type: "password", name: "password", autocomplete: "current-password", required: "" });
  const err = el("p", { class: "err", role: "alert" });
  const submit = el("button", { class: "btn btn-primary", type: "submit" }, "Sign in");
  const form = el("form", null,
    el("label", { class: "field" }, el("span", { text: "Work email" }), email),
    el("label", { class: "field" }, el("span", { text: "Password" }), password), err, submit);
  form.onsubmit = async (e) => {
    e.preventDefault(); err.textContent = ""; busy(submit, true, "Signing in…");
    try {
      const d = await api("/api/auth/login", { method: "POST", body: { email: email.value.trim(), password: password.value }, allow401: true });
      S.me = d.user; S.auth = { enabled: true, user: d.user };
      done();
    } catch (ex) { err.textContent = ex.status === 429 ? ex.message : ex.status === 401 ? "That email and password don't match a staff account." : ex.message; busy(submit, false); password.select(); }
  };
  // Servers that still use one shared API key (no staff accounts) sign in with the key.
  const key = el("input", { class: "input", type: "password", autocomplete: "off", placeholder: "MECHUS_API_KEY", value: store.get("key", "") });
  const keyBtn = el("button", { class: "btn btn-secondary", type: "submit" }, "Use API key");
  const keyForm = el("form", null, el("label", { class: "field" }, el("span", { text: "Server API key" }), key), keyBtn);
  keyForm.onsubmit = async (e) => {
    e.preventDefault(); store.set("key", key.value.trim()); busy(keyBtn, true, "Checking…");
    try { await api("/api/estates/status", { allow401: true }); done(); }
    catch (ex) { toast(ex.status === 401 ? "That API key was not accepted" : ex.message, "err"); busy(keyBtn, false); }
  };
  function done() { showing = false; root.hidden = true; $("shell").hidden = false; rc(root); onDone(); }
  const point = (ic, title, text) => el("li", null, el("span", { class: "li-ic" }, icon(ic, 15)), el("div", null, el("b", { text: title }), el("span", { text })));
  const aside = el("aside", { class: "login-aside", "aria-hidden": "true" },
    el("h2", { text: "Every bed on the record." }),
    el("ul", null,
      point("bed", "Per-bed baselines", "Residents walk their room on a FaceTime call or a private link."),
      point("scan", "Only what's new", "Move-out is compared to move-in, so wear and pre-existing damage aren't charged."),
      point("shield", "Nothing sends itself", "Staff review every item before a statement reaches a resident.")));
  rc(root, el("div", { class: "login-wrap" }, aside, el("div", { class: "card login" },
    el("img", { src: "/static/img/tally-logo.svg", alt: "Tally" }),
    el("h1", { text: "Sign in" }),
    el("p", { class: "muted", style: { margin: 0 }, text: "Move-in and move-out records for your team." }),
    staffEnabled ? form : null,
    staffEnabled ? el("details", { class: "advanced" }, el("summary", { text: "Use a server API key instead" }), keyForm) : keyForm,
    el("p", { class: "small muted", style: { marginTop: "18px" } }, icon("shield", 13), " Ask your Tally admin if you need an account."))));
  setTimeout(() => (staffEnabled ? email : key).focus(), 30);
}

export async function signOut() {
  try { await api("/api/auth/logout", { method: "POST" }); } catch {}
  S.me = null;
  store.set("key", "");
  location.hash = "#/home";
  location.reload();
}
