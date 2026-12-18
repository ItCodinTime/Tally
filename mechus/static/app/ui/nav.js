// Sidebar (desktop) and bottom tab bar (phones). Both render the same items.
import { $, el, icon, rc } from "../core/dom.js";
import { initials } from "../core/format.js";
import { S } from "../core/state.js";

export const NAV = [["home", "Home", "inbox"], ["residents", "Residents", "users"], ["units", "Units", "grid"], ["inspections", "Inspections", "scan"], ["reports", "Reports", "doc"], ["settings", "Settings", "gear"]];
const TABBAR = ["home", "residents", "units", "inspections", "reports"];

// Which nav item a route belongs to.
export function navKey(view) {
  return { property: "units", meetings: "settings" }[view] || view;
}

export function renderNav() {
  const active = navKey((S.route || {}).view || "home");
  const counts = S.counts || {};
  const link = (key, label, ic, cls) => el("a", { href: "#/" + key, class: (active === key ? "on " : "") + (cls || ""), "aria-current": active === key ? "page" : null, title: label },
    icon(ic, 18), el("span", { class: "lbl", text: label }), counts[key] ? el("span", { class: "count", text: String(counts[key]) }) : null);
  rc($("nav"), NAV.map(([k, label, ic]) => link(k, label, ic)));
  rc($("tabbar"), NAV.filter(([k]) => TABBAR.includes(k)).map(([k, label, ic]) => link(k, label, ic)));
  const gear = $("settingsBtn");
  if (gear) gear.classList.toggle("on", active === "settings");
  const me = S.me;
  rc($("meCard"), el("span", { class: "avatar t", text: initials(me ? me.name || me.email : "Tally") }),
    el("div", { class: "grow" }, el("div", { class: "t", text: me ? me.name || me.email : "Staff" }), el("div", { class: "s", text: me ? me.email : (S.auth && S.auth.enabled === false ? "Sign-in not enabled" : "") })));
}
