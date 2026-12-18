// Reports from FaceTime / browser walkthrough calls (one per call), with a review filter.
import { $, el, icon, rc } from "../core/dom.js";
import { ago } from "../core/format.js";
import { api } from "../core/api.js";
import { apiUrl } from "../core/state.js";
import { crumbs, emptyState, pageIntro } from "../ui/common.js";
import { chips, query } from "../ui/list.js";

const TONE = { passed: "green", needs_review: "red", incomplete: "amber", in_progress: "amber", no_answer: "red" };
const LABEL = { passed: "Passed", needs_review: "Needs review", incomplete: "Incomplete", in_progress: "In progress", no_answer: "Did not connect" };

export async function viewReports() {
  crumbs(["Reports"]);
  const d = await api("/api/estates/checks");
  const all = d.reports || [];
  const filter = query().get("filter") || "";
  const rows = all.filter((r) => !filter || (filter === "review" ? r.result === "needs_review" : filter === "move_out" || filter === "move_in" ? r.mode === filter : r.result === filter));
  const n = (f) => all.filter(f).length;
  const row = (r) => {
    const c = r.counts || {};
    return el("div", { class: "list-row" },
      el("span", { class: "ico " + (TONE[r.result] || "") }, icon("doc")),
      el("a", { class: "grow", href: r.report_url, target: "_blank", rel: "noopener", style: { textDecoration: "none", minWidth: "200px" } },
        el("div", { class: "t", text: r.headline }),
        el("div", { class: "s", text: `${c.ok || 0} of ${c.areas || 0} areas checked out · ${c.issues || 0} issue${c.issues === 1 ? "" : "s"} · ${ago(r.at)}` })),
      el("div", { class: "acts" },
        el("span", { class: "tag " + (TONE[r.result] || ""), text: LABEL[r.result] || "Unknown" }),
        el("a", { class: "btn btn-ghost btn-sm", href: r.report_url, target: "_blank", rel: "noopener", text: "Open" }),
        String(r.report_url).startsWith("/checks/") ? el("a", { class: "btn btn-secondary btn-sm", href: apiUrl(r.report_url + "/report.pdf"), download: "" }, icon("doc", 14), "PDF") : null));
  };
  rc($("view"),
    pageIntro("Reports", el("p", { class: "lede", text: "One report per walkthrough call, with photos of what Tally saw. Uploaded-footage reports live under Inspections." })),
    el("div", { class: "filters" }, chips("filter", [["review", "Needs review", n((r) => r.result === "needs_review")], ["passed", "Passed", n((r) => r.result === "passed")], ["move_in", "Move-in", n((r) => r.mode === "move_in")], ["move_out", "Move-out", n((r) => r.mode === "move_out")]], "All reports")),
    rows.length ? el("div", { class: "card" }, rows.map(row))
      : all.length ? el("div", { class: "card none", text: "No reports match this filter." })
        : emptyState("doc", "No reports yet", "Start a walkthrough from Residents. Its report appears here when the call ends.", el("a", { class: "btn btn-primary", href: "#/residents" }, "Go to residents")));
}
