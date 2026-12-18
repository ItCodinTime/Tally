// Inspections across every unit, filtered on the server (one request, not one per unit).
import { $, el, icon, rc } from "../core/dom.js";
import { KIND, ago, range } from "../core/format.js";
import { api } from "../core/api.js";
import { every, rerender } from "../core/state.js";
import { crumbs, emptyState, pageIntro, statusTag } from "../ui/common.js";
import { chips, clearFilters, facetSelect, query, setQuery } from "../ui/list.js";

const PAGE = 50;

export async function viewInspections() {
  crumbs(["Inspections"]);
  const q = query();
  const params = new URLSearchParams({ limit: String(PAGE) });
  for (const k of ["status", "kind", "community", "building", "review", "cursor"]) if (q.get(k)) params.set(k, q.get(k));
  const d = await api("/api/estates/inspections?" + params);
  const rows = d.inspections || [], facets = d.facets || {};
  const filters = el("div", { class: "filters" },
    chips("kind", [["move_in", "Move-in"], ["move_out", "Move-out"], ["routine", "Routine"]], "All types"),
    el("span", { class: "sep" }),
    facetSelect("status", "Any status", ["ready", "processing", "draft", "failed"], { ready: "Ready", processing: "Processing", draft: "Draft", failed: "Failed" }),
    facetSelect("review", "Any review state", ["pending", "disputed"], { pending: "Needs review", disputed: "Disputed by resident" }),
    facetSelect("community", "All communities", facets.communities || []),
    facetSelect("building", "All buildings", facets.buildings || []),
    clearFilters(["status", "kind", "community", "building", "review", "cursor"]));
  const filtered = ["status", "kind", "community", "building", "review"].some((k) => q.get(k));
  const list = rows.length ? el("div", { class: "card" }, rows.map((i) => {
    const p = i.property || {}, t = i.totals || {};
    return el("a", { class: "list-row", href: i.status === "ready" ? `#/p/${p.id}/report/${i.id}` : `#/p/${p.id}/inspections` },
      el("span", { class: "ico " + (i.status === "failed" ? "red" : i.status === "ready" ? ((t.pending_review) ? "amber" : "green") : "") }, icon(i.kind === "move_out" ? "doc" : "scan")),
      el("div", { class: "grow" }, el("div", { class: "t", text: `${KIND[i.kind] || i.kind} · ${p.name || "Unit"}` }),
        el("div", { class: "s", text: [i.resident_name, `${i.media_count} file${i.media_count === 1 ? "" : "s"}`, `${i.rooms} room${i.rooms === 1 ? "" : "s"}`, i.kind === "move_out" && i.status === "ready" ? range(t.chargeable_low, t.chargeable_high) + " est." : ""].filter(Boolean).join(" · ") })),
      i.open_disputes ? el("span", { class: "tag red", text: `${i.open_disputes} disputed` }) : null,
      statusTag(i), el("span", { class: "when", text: ago(i.created_at) }));
  })) : filtered ? el("div", { class: "card none", text: "No inspections match these filters." })
    : emptyState("scan", "No inspections yet", "Open a unit and upload walkthrough footage, or start a FaceTime walkthrough from Residents.", el("a", { class: "btn btn-primary", href: "#/units" }, "Go to units"));
  const more = d.next_cursor ? el("div", { class: "row", style: { justifyContent: "center", marginTop: "16px" } },
    el("button", { class: "btn btn-secondary", onclick: () => setQuery({ cursor: d.next_cursor }) }, "Older inspections")) : null;
  const newer = q.get("cursor") ? el("button", { class: "btn btn-ghost btn-sm", onclick: () => setQuery({ cursor: "" }) }, "Back to newest") : null;
  rc($("view"), pageIntro("Inspections", el("span", { class: "count-meta", text: String(d.total ?? rows.length) }), newer), filters, list, more);
  if (rows.some((i) => i.status === "processing")) every(3000, rerender);
}
