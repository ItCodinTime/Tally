// ⌘K / "/" command palette: jump to a page, unit, resident or report.
import { $, el, icon, rc } from "../core/dom.js";
import { api } from "../core/api.js";
import { S } from "../core/state.js";
import { openUnitDialog } from "./unit-dialog.js";

const PAGES = [["Home", "#/home", "inbox"], ["Residents", "#/residents", "users"], ["Units", "#/units", "grid"], ["Inspections", "#/inspections", "scan"], ["Reports", "#/reports", "doc"], ["Settings", "#/settings", "gear"]];
let residents = null;

export function bindPalette() {
  const dlg = $("dlgPalette"), input = $("paletteInput"), list = $("paletteResults");
  let items = [], active = 0;

  const open = async () => {
    input.value = ""; draw(); dlg.showModal(); input.focus();
    if (!residents) { try { residents = (await api("/api/estates/residents")).residents || []; } catch { residents = []; } if (dlg.open) draw(); }
  };
  const go = (item) => { dlg.close(); if (item.run) item.run(); else location.hash = item.href; };

  function draw() {
    const q = input.value.trim().toLowerCase();
    const match = (...xs) => !q || xs.join(" ").toLowerCase().includes(q);
    const groups = [
      ["Actions", [{ label: "Add unit", icon: "plus", run: () => openUnitDialog() }, { label: "Add resident", icon: "plus", href: "#/residents?add=1" }, { label: "Import roster (CSV)", icon: "table", href: "#/residents?import=1" }].filter((a) => match(a.label))],
      ["Pages", PAGES.filter(([l]) => match(l)).map(([label, href, ic]) => ({ label, href, icon: ic }))],
      ["Units", S.props.filter((p) => match(p.name, p.community, p.building, p.unit, p.address)).slice(0, 8).map((p) => ({ label: p.name, sub: [p.community, p.building].filter(Boolean).join(" · "), href: `#/p/${p.id}`, icon: "house" }))],
      ["Residents", (residents || []).filter((r) => q && match(r.resident.name, r.resident.phone, r.unit)).slice(0, 8).map((r) => ({ label: r.resident.name || "Resident", sub: [r.unit, (r.occupancy || {}).bed_label].filter(Boolean).join(" · "), href: `#/p/${r.id}/residents`, icon: "user" }))],
    ].filter(([, xs]) => xs.length);
    items = groups.flatMap(([, xs]) => xs);
    active = Math.min(active, Math.max(0, items.length - 1));
    let n = 0;
    rc(list, items.length ? groups.map(([title, xs]) => [el("div", { class: "grp", text: title }), xs.map((it) => {
      const i = n++;
      return el("a", { class: "item", href: it.href || "#", role: "option", "aria-selected": String(i === active), onclick: (e) => { e.preventDefault(); go(it); }, onmousemove: () => { if (active !== i) { active = i; draw(); } } },
        icon(it.icon, 16), el("span", { text: it.label }), it.sub ? el("span", { class: "s", text: it.sub }) : null);
    })]) : el("div", { class: "hint", text: "Nothing matches. Try a unit, resident name or phone number." }));
  }
  input.oninput = () => { active = 0; draw(); };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); active = Math.min(items.length - 1, active + 1); draw(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = Math.max(0, active - 1); draw(); }
    else if (e.key === "Enter" && items[active]) { e.preventDefault(); go(items[active]); }
  };
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  $("searchBtn").onclick = open;
  addEventListener("keydown", (e) => {
    const t = e.target;
    const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t && t.isContentEditable);
    if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) { e.preventDefault(); if (!dlg.open) open(); }
  });
  addEventListener("hashchange", () => { residents = null; });
}
