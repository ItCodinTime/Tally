// Units: every unit as a card, grouped filters by community and building.
import { $, el, icon, rc } from "../core/dom.js";
import { api, thumbUrl } from "../core/api.js";
import { initials } from "../core/format.js";

// "House 12" -> "H12", "4B" -> "4B", "Building A · 2A" -> "2A"
function monogram(name) {
  const last = String(name).replace(/^.*·\s*/, "").trim();
  if (last.length <= 3) return last.toUpperCase();
  const words = last.split(/\s+/);
  const num = (last.match(/\d+[A-Za-z]?$/) || [""])[0];
  if (num) return (words.length > 1 ? words[0][0].toUpperCase() : "") + num.slice(0, 3);
  return initials(last);
}
import { S } from "../core/state.js";
import { actions, crumbs, emptyState, loadProps, pageIntro, sampleBtn, statusTag, WALK } from "../ui/common.js";
import { clearFilters, facetSelect, query, searchBox } from "../ui/list.js";
import { openUnitDialog } from "../ui/unit-dialog.js";

export async function viewUnits() {
  crumbs(["Units"]);
  actions(el("button", { class: "btn btn-primary", onclick: () => openUnitDialog() }, icon("plus"), el("span", { class: "lbl", text: "Add unit" })));
  const [, res] = await Promise.all([loadProps(), api("/api/estates/residents").catch(() => ({ residents: [] }))]);
  // Walkthrough state per occupancy, so each card can show every bed's move-in / move-out.
  const states = new Map((res.residents || []).filter((r) => r.occupancy).map((r) => [r.occupancy.id, r]));
  if (!S.props.length) {
    rc($("view"), pageIntro("Units"), emptyState("house", "No units yet", "Import your roster, add your first unit, or load a sample to see a finished report.",
      el("a", { class: "btn btn-primary", href: "#/residents?import=1" }, icon("table"), "Import roster"),
      el("button", { class: "btn btn-secondary", onclick: () => openUnitDialog() }, icon("plus"), "Add unit"), sampleBtn()));
    if (query().get("new") === "1") openUnitDialog();
    return;
  }
  const q = query();
  const uniq = (f) => [...new Set(S.props.map(f).filter(Boolean))].sort();
  let term = (q.get("q") || "").toLowerCase();
  const grid = el("div", { class: "props" });
  const count = el("span", { class: "count-meta" });
  const draw = () => {
    const shown = S.props.filter((p) => (!q.get("community") || p.community === q.get("community")) && (!q.get("building") || p.building === q.get("building"))
      && (!term || [p.name, p.address, p.unit, p.community, p.building, ...(p.residents || []).map((r) => r.name)].join(" ").toLowerCase().includes(term)));
    count.textContent = shown.length === S.props.length ? String(S.props.length) : `${shown.length} of ${S.props.length}`;
    rc(grid, shown.length ? shown.map((p) => unitCard(p, states)) : el("div", { class: "muted", style: { padding: "20px 0" }, text: "No units match these filters." }));
  };
  rc($("view"),
    pageIntro("Units", count),
    el("div", { class: "filters" }, searchBox("Search units or residents", (s) => { term = s; draw(); }),
      facetSelect("community", "All communities", uniq((p) => p.community)), facetSelect("building", "All buildings", uniq((p) => p.building)), clearFilters(["community", "building", "q"])),
    grid);
  draw();
  if (q.get("new") === "1") openUnitDialog();
}

function unitCard(p, states) {
  const l = p.latest;
  const people = new Map((p.residents || []).map((r) => [r.id, r]));
  const current = (p.occupancies || []).filter((o) => ["active", "notice"].includes(o.status))
    .sort((a, b) => String(a.bed_label || "").localeCompare(String(b.bed_label || "")));
  const stateOf = (o, mode) => ((states.get(o.id) || {})[mode + "_state"]) || "not_started";
  const recorded = current.filter((o) => ["done", "needs_review"].includes(stateOf(o, "move_in"))).length;
  const pill = (o, mode, short) => {
    const st = stateOf(o, mode), [label, tone] = WALK[st] || [st, ""];
    return el("span", { class: "wpill " + tone, title: `${short === "In" ? "Move-in" : "Move-out"}: ${label}` }, el("span", { class: "k", text: short }), label);
  };
  const thumb = l && l.thumb ? el("div", { class: "uthumb", style: { backgroundImage: `url("${thumbUrl(l.thumb)}")` } })
    : el("div", { class: "uthumb mono-thumb", text: monogram(p.unit || p.name || "?") });
  return el("a", { class: "card ucard", href: `#/p/${p.id}` },
    el("div", { class: "ucard-head" }, thumb,
      el("div", { class: "grow" }, el("div", { class: "name", text: p.name }), el("div", { class: "addr", text: [p.community, p.building].filter(Boolean).join(" · ") || p.address || "No community set" })),
      l ? statusTag(l) : null),
    el("div", { class: "ubeds" }, current.length ? current.map((o) => {
      const r = people.get(o.resident_id) || (states.get(o.id) || {}).resident || {};
      return el("div", { class: "ubed" }, el("span", { class: "avatar t", text: initials(r.name || "?") }),
        el("div", { class: "grow" }, el("div", { class: "rn", text: r.name || "Resident" }), el("div", { class: "rb", text: [o.bed_label || o.space_label, o.academic_term].filter(Boolean).join(" · ") || "Bed not set" })),
        pill(o, "move_in", "In"), pill(o, "move_out", "Out"));
    }) : el("div", { class: "ubed empty-bed", text: "No current residents" })),
    el("div", { class: "ucard-foot" },
      current.length ? el("div", { class: "grow" },
        el("div", { class: "small muted", text: `${recorded} of ${current.length} move-in baseline${current.length === 1 ? "" : "s"} on record` }),
        el("div", { class: "meter thin", role: "img", "aria-label": `${recorded} of ${current.length} move-ins recorded` }, el("i", { style: { width: (recorded / current.length) * 100 + "%" } })))
        : el("div", { class: "grow small muted", text: `${p.inspections} inspection${p.inspections === 1 ? "" : "s"}` }),
      p.sample ? el("span", { class: "tag amber", text: "Sample" }) : null,
      p.chat_id ? el("span", { class: "tag green", title: "iMessage group connected" }, el("span", { class: "d" }), "iMessage") : null));
}
