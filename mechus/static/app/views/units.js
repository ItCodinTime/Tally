// Units: every unit as a card, grouped filters by community and building.
import { $, el, icon, rc } from "../core/dom.js";
import { thumbUrl } from "../core/api.js";
import { S } from "../core/state.js";
import { actions, crumbs, emptyState, loadProps, pageIntro, sampleBtn, statusTag } from "../ui/common.js";
import { clearFilters, facetSelect, query, searchBox } from "../ui/list.js";
import { openUnitDialog } from "../ui/unit-dialog.js";

export async function viewUnits() {
  crumbs(["Units"]);
  actions(el("button", { class: "btn btn-primary", onclick: () => openUnitDialog() }, icon("plus"), el("span", { class: "lbl", text: "Add unit" })));
  await loadProps();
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
    rc(grid, shown.length ? shown.map(unitCard) : el("div", { class: "muted", style: { padding: "20px 0" }, text: "No units match these filters." }));
  };
  rc($("view"),
    pageIntro("Units", count),
    el("div", { class: "filters" }, searchBox("Search units or residents", (s) => { term = s; draw(); }),
      facetSelect("community", "All communities", uniq((p) => p.community)), facetSelect("building", "All buildings", uniq((p) => p.building)), clearFilters(["community", "building", "q"])),
    grid);
  draw();
  if (q.get("new") === "1") openUnitDialog();
}

function unitCard(p) {
  const l = p.latest;
  const img = l && l.thumb ? el("div", { class: "img", style: { backgroundImage: `url("${thumbUrl(l.thumb)}")` } }) : el("div", { class: "img placeholder-img" }, icon("house", 34));
  if (l) img.append(statusTag(l));
  const current = (p.occupancies || []).filter((o) => ["active", "notice"].includes(o.status)).length;
  return el("a", { class: "card prop", href: `#/p/${p.id}` }, img,
    el("div", { class: "body" }, el("div", { class: "name", text: p.name }), el("div", { class: "addr", text: [p.community, p.building].filter(Boolean).join(" · ") || p.address || "" }),
      el("div", { class: "meta" }, p.sample ? el("span", { class: "tag amber", text: "Sample" }) : null,
        el("span", { class: "tag" }, icon("bed", 12), `${current} resident${current === 1 ? "" : "s"}`),
        el("span", { class: "tag", text: `${p.inspections} inspection${p.inspections === 1 ? "" : "s"}` }),
        p.chat_id ? el("span", { class: "tag green" }, el("span", { class: "d" }), "iMessage") : null)));
}
