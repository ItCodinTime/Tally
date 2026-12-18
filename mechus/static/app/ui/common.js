// Small shared UI pieces: status tags, empty states, the sample button, page chrome.
import { $, el, icon, rc } from "../core/dom.js";
import { KIND } from "../core/format.js";
import { api } from "../core/api.js";
import { busy, toast } from "../core/toast.js";
import { S } from "../core/state.js";

export function crumbs(...parts) {
  rc($("crumbs"), ...parts.flatMap((p, i) => {
    const node = p[1] ? el("a", { href: p[1], text: p[0] }) : el("b", { text: p[0] });
    return i ? [el("span", { class: "sep", text: "/" }), node] : [node];
  }));
  document.title = `${parts[parts.length - 1][0]} · Tally`;
}
export function actions(...nodes) { rc($("topActions"), ...nodes.filter(Boolean)); }

export function pageIntro(title, ...extra) {
  return el("div", { class: "page-intro" }, el("h1", { text: title }), ...extra);
}

export function emptyState(ic, title, text, ...buttons) {
  return el("div", { class: "card empty" }, icon(ic, 36), el("strong", { text: title }), text ? el("span", { text }) : null,
    buttons.length ? el("div", { class: "row" }, buttons) : null);
}

export function statusTag(i) {
  if (i.status === "processing") return el("span", { class: "tag accent" }, el("span", { class: "spin", style: { width: "10px", height: "10px", borderWidth: "1.5px" } }), "Processing");
  if (i.status === "failed") return el("span", { class: "tag red", text: "Failed" });
  if (i.status === "draft") return el("span", { class: "tag", text: "Draft" });
  const pend = (i.totals || {}).pending_review;
  return pend ? el("span", { class: "tag amber", text: `${KIND[i.kind]} · ${pend} to review` }) : el("span", { class: "tag green", text: `${KIND[i.kind]} · ready` });
}

export const propStatus = (p) => {
  const l = p.latest;
  if (!l) return ["No reports", ""];
  if (l.status === "processing") return ["Processing", "blue"];
  if (l.status === "failed") return ["Failed", "red"];
  if (l.status === "draft") return ["Draft", ""];
  return (l.totals || {}).pending_review ? ["Needs review", "amber"] : ["Ready", "green"];
};

// Walkthrough state of one resident occupancy, as returned by /api/estates/residents.
export const WALK = {
  not_started: ["Not started", ""], in_progress: ["In progress", "amber"], needs_review: ["Needs review", "red"],
  incomplete: ["Incomplete", "amber"], no_answer: ["No answer", "red"], done: ["Done", "green"],
};

export function sampleBtn(cls = "btn btn-secondary") {
  const b = el("button", { class: cls, type: "button" }, icon("sparkle"), "Load sample unit");
  b.onclick = async () => {
    busy(b, true, "Building sample…");
    try { const d = await api("/api/estates/sample", { method: "POST" }); toast("Sample unit ready: a finished move-in + move-out"); await loadProps(); location.hash = `#/p/${d.property.id}/report`; }
    catch (e) { toast(e.message, "err"); busy(b, false); }
  };
  return b;
}

export async function loadStatus() { try { S.status = await api("/api/estates/status"); } catch { S.status = null; } }
export async function loadProps() { try { S.props = (await api("/api/estates/properties")).properties || []; } catch { S.props = []; } }

export const unitLine = (p) => [p.community, p.building, p.unit && "Unit " + p.unit].filter(Boolean).join(" · ") || p.address || "";

// Overflow menu: a "…" button with secondary actions. items: { label, ic, onclick?, href?, danger? }.
export function menu(items, label = "More actions") {
  const box = el("details", { class: "menu" });
  const close = () => { box.open = false; };
  box.append(el("summary", { class: "btn btn-secondary btn-icon", "aria-label": label, title: label }, icon("more", 16)),
    el("div", { class: "menu-pop", role: "menu" }, items.filter(Boolean).map((it) => {
      const node = el(it.href ? "a" : "button", { class: "menu-item" + (it.danger ? " danger" : ""), role: "menuitem", type: it.href ? null : "button",
        href: it.href || null, target: it.target || null, rel: it.target ? "noopener" : null }, it.ic ? icon(it.ic, 15) : null, it.label);
      node.addEventListener("click", (e) => { close(); if (it.onclick) { e.preventDefault(); it.onclick(e); } });
      return node;
    })));
  const outside = (e) => { if (!box.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === "Escape") { close(); box.querySelector("summary").focus(); } };
  box.addEventListener("toggle", () => {
    if (box.open) { document.addEventListener("pointerdown", outside); document.addEventListener("keydown", esc); }
    else { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", esc); }
  });
  return box;
}
