// Roster import: upload or paste a CSV, preview what will be created, then import.
import { $, el, icon, rc } from "../core/dom.js";
import { api } from "../core/api.js";
import { busy, toast } from "../core/toast.js";
import { rerender } from "../core/state.js";
import { loadProps } from "../ui/common.js";
import { setQuery } from "../ui/list.js";

const COLUMNS = ["community", "building", "unit", "bed", "name", "phone", "email", "term", "start", "end", "platform"];
const SAMPLE = "community,building,unit,bed,name,phone,term,start,end,platform\nThe Nine at Austin,Building A,4B,Bed A,Penelope Reyes,+15125550102,2026–27,2026-08-15,2027-07-31,apple\nThe Nine at Austin,Building A,4B,Bed B,Joey Tribbiani,+15125550103,2026–27,2026-08-15,2027-07-31,android\n";

export function openRosterImport() {
  const dlg = $("dlgImport"), body = $("importBody"), foot = $("importFoot");
  let csv = "", preview = null;
  const text = el("textarea", { class: "input mono", rows: "8", placeholder: SAMPLE.split("\n").slice(0, 2).join("\n"), spellcheck: "false", "aria-label": "Roster CSV" });
  const file = el("input", { type: "file", accept: ".csv,text/csv", hidden: true });
  const err = el("p", { class: "err" });
  file.onchange = async () => { const f = file.files[0]; if (!f) return; text.value = await f.text(); csv = text.value; await check(); };
  const template = () => {
    const a = el("a", { href: "data:text/csv;charset=utf-8," + encodeURIComponent(SAMPLE), download: "tally-roster-template.csv" });
    document.body.append(a); a.click(); a.remove();
  };

  async function check() {
    csv = text.value.trim();
    err.textContent = "";
    if (!csv) { err.textContent = "Choose a CSV file or paste rows first."; return; }
    try { preview = await api("/api/estates/roster/import?dry_run=1", { method: "POST", body: { csv } }); draw(); }
    catch (e) { err.textContent = e.message; }
  }
  async function commit(btn) {
    busy(btn, true, "Importing…");
    try {
      const r = await api("/api/estates/roster/import", { method: "POST", body: { csv } });
      const s = r.summary || {};
      toast(`Imported ${s.residents_new || 0} resident${s.residents_new === 1 ? "" : "s"} into ${s.units_touched || s.units_new || 0} unit${(s.units_touched || s.units_new) === 1 ? "" : "s"}`);
      dlg.close(); await loadProps(); setQuery({ import: "" }); rerender();
    } catch (e) { err.textContent = e.message; busy(btn, false); }
  }

  function draw() {
    if (!preview) {
      rc(body,
        el("p", { class: "muted", style: { marginTop: 0 }, text: "One row per resident and bed. Tally creates any unit it doesn't know yet and matches existing ones by community, building and unit. Re-importing the same file doesn't create duplicates." }),
        el("div", { class: "row" }, el("button", { class: "btn btn-secondary", type: "button", onclick: () => file.click() }, icon("upload"), "Choose CSV file"),
          el("button", { class: "btn btn-ghost", type: "button", onclick: template }, icon("doc"), "Download template"), file),
        el("label", { class: "field", style: { marginTop: "14px" } }, el("span", { text: "Or paste rows (first line is the header)" }), text),
        el("p", { class: "small muted", text: "Columns: " + COLUMNS.join(", ") + ". Name, unit and phone (like +15551234567) are required; dates are YYYY-MM-DD; platform is auto, apple or android." }),
        err);
      rc(foot, el("button", { class: "btn btn-secondary", type: "button", onclick: () => dlg.close() }, "Cancel"),
        el("button", { class: "btn btn-primary", type: "button", onclick: check }, "Preview import"));
      return;
    }
    const s = preview.summary || {}, rows = preview.rows || [];
    const go = el("button", { class: "btn btn-primary", type: "button", disabled: !s.ok || null }, icon("check"), `Import ${s.ok || 0} resident${s.ok === 1 ? "" : "s"}`);
    go.onclick = () => commit(go);
    rc(body,
      el("div", { class: "row", style: { marginBottom: "12px" } },
        el("span", { class: "tag green", text: `${s.ok || 0} ready` }), s.errors ? el("span", { class: "tag red", text: `${s.errors} with errors (skipped)` }) : null,
        s.duplicates ? el("span", { class: "tag", text: `${s.duplicates} already on file` }) : null,
        el("span", { class: "small muted", text: `${s.units_new || 0} new unit${s.units_new === 1 ? "" : "s"}` })),
      el("div", { class: "import-preview" }, el("table", { class: "tbl" },
        el("thead", null, el("tr", null, ["Line", "Name", "Unit", "Bed", "Phone", "Term", "Result"].map((h) => el("th", { text: h })))),
        el("tbody", null, rows.map((r) => el("tr", { class: r.errors && r.errors.length ? "bad" : "" },
          el("td", { class: "mono", text: String(r.line) }), el("td", { text: r.name || "—" }),
          el("td", { text: [r.community, r.building, r.unit].filter(Boolean).join(" · ") || "—" }), el("td", { text: r.bed || "" }),
          el("td", { class: "mono", text: r.phone || "" }), el("td", { text: r.term || "" }),
          el("td", { text: r.errors && r.errors.length ? r.errors.join("; ") : r.action === "duplicate" ? "Already on file" : r.action === "create_unit" ? "New unit + resident" : "New resident" })))))),
      err);
    rc(foot, el("button", { class: "btn btn-secondary", type: "button", onclick: () => { preview = null; draw(); } }, "Back"), go);
  }
  draw();
  $("importClose").onclick = () => dlg.close();
  dlg.onclose = () => setQuery({ import: "" });
  if (!dlg.open) dlg.showModal();
}
