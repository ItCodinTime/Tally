// Hash router. Old route names (#/overview, #/tenants, #/properties, #/messages) still work.
import { $, el, icon, rc, skel } from "./dom.js";
import { S, clearTimers, setRerender } from "./state.js";
import { renderNav } from "../ui/nav.js";
import { actions } from "../ui/common.js";
import { removeBulkbar } from "../ui/list.js";
import { viewHome } from "../views/home.js";
import { viewResidents } from "../views/residents.js";
import { viewUnits } from "../views/units.js";
import { viewUnit } from "../views/unit.js";
import { viewInspections } from "../views/inspections.js";
import { viewReports } from "../views/reports.js";
import { viewSettings } from "../views/settings.js";
import { viewMeetings } from "../views/meetings.js";

const ALIASES = { overview: "home", tenants: "residents", properties: "units", messages: "home" };
const VIEWS = { home: viewHome, residents: viewResidents, units: viewUnits, property: viewUnit, inspections: viewInspections, reports: viewReports, settings: viewSettings, meetings: viewMeetings };

export function parseRoute() {
  const [path, q] = (location.hash.slice(1) || "/home").split("?");
  const parts = path.split("/").filter(Boolean);
  const query = new URLSearchParams(q || "");
  if (parts[0] === "p" || parts[0] === "u") return { view: "property", pid: parts[1], tab: parts[2] || "", iid: parts[3] || "", query };
  const view = ALIASES[parts[0]] || parts[0] || "home";
  return { view, query };
}

let seq = 0;
export async function route(keepScroll = false) {
  const y = scrollY;
  const mine = ++seq;
  clearTimers();
  removeBulkbar();
  S.route = parseRoute();
  const r = S.route;
  const view = VIEWS[r.view];
  if (!view) { location.replace("#/home"); return; }
  const [path] = location.hash.slice(1).split("?");
  const canonical = r.view === "property" ? null : "/" + r.view;
  if (canonical && path !== canonical && ALIASES[path.slice(1)]) { history.replaceState(null, "", "#" + canonical + (r.query.toString() ? "?" + r.query : "")); }
  // A re-render keeps the current page on screen until the new one is ready (no skeleton flash).
  if (!keepScroll) rc($("view"), ...skel(120, 3).map((s) => (s.style.marginTop = "14px", s)));
  actions();
  renderNav();
  try {
    await view(r);
  } catch (e) {
    if (mine !== seq) return; // a newer navigation already replaced this page
    if (e.status === 401) return; // the sign-in screen takes over
    rc($("view"), el("div", { class: "card empty" }, icon("alert", 36), el("strong", { text: "Couldn't load this page" }), el("span", { text: e.message }),
      el("div", { class: "row" }, el("button", { class: "btn btn-secondary", onclick: () => route() }, icon("refresh"), "Try again"))));
  }
  if (mine === seq) scrollTo(0, keepScroll ? y : 0);
}

// Views call rerender() after a change: same page, same scroll position.
setRerender(() => route(true));
