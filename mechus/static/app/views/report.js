// One inspection report: review progress, findings by room, a live draft statement and the evidence record.
// Finding cards live in report-finding.js, the large viewer / review mode in report-review.js.
import { el, icon, put, rc } from "../core/dom.js";
import { CAT, KIND, ago, range } from "../core/format.js";
import { api, chertGuard } from "../core/api.js";
import { busy, copyText, toast } from "../core/toast.js";
import { DEMO } from "../core/state.js";
import { emptyState, menu } from "../ui/common.js";
import { bulkbar, selection } from "../ui/list.js";
import { audioBlock, evidencePanel } from "./report-record.js";
import { chargeable, chargeValue, disputeOpen, findingCard, isDisputed } from "./report-finding.js";
import { openViewer } from "./report-review.js";

// R opens review mode while a report is on screen.
let startReview = null;
document.addEventListener("keydown", (e) => {
  if (!startReview || !document.getElementById("reportRoot") || document.querySelector(".viewer, dialog[open]")) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "r" || e.key === "R") { e.preventDefault(); startReview(); }
});

export async function renderReport(body, p, insps, iid) {
  if (!iid) { startReview = null; put(body, emptyState("doc", "No finished reports yet", "Process an inspection and the report appears here.")); return; }
  const insp = (await api(`/api/estates/inspections/${iid}`)).inspection;
  const ready = insps.filter((i) => i.status === "ready");
  const isOut = insp.kind === "move_out";
  const picker = ready.length > 1 ? el("select", { class: "input", style: { width: "auto" }, "aria-label": "Choose report", onchange: (e) => (location.hash = `#/p/${p.id}/report/${e.target.value}`) },
    ready.map((i) => el("option", { value: i.id, selected: i.id === iid ? true : null, text: `${KIND[i.kind]} · ${new Date((i.processed_at || i.created_at) * 1000).toLocaleDateString()}` }))) : null;
  const shareUrl = location.origin + "/r/" + insp.share_token;

  // Residents who can be charged: everyone currently in the unit, plus whoever this inspection is for.
  const liveOcc = (p.occupancies || []).filter((o) => ["active", "notice"].includes(o.status) || o.id === insp.occupancy_id);
  const byId = Object.fromEntries((p.residents || []).map((r) => [r.id, r]));
  const residents = [...new Map(liveOcc.map((o) => byId[o.resident_id]).filter(Boolean).map((r) => [r.id, r])).values()];

  const root = el("div", { id: "reportRoot", class: "report" });
  const head = el("div"), progressCard = el("div"), filtersBar = el("div", { class: "review-bar" }), roomsWrap = el("div", { class: "r-rooms" }), aside = el("aside", { class: "r-aside" });
  put(root, head, progressCard, el("div", { class: "r-layout" }, el("div", { class: "r-main" }, filtersBar, roomsWrap), aside));
  put(body, root);

  let filter = "all";
  const asideOpen = { statement: !matchMedia("(max-width: 1180px)").matches, rooms: !matchMedia("(max-width: 1180px)").matches };
  const sel = selection(() => draw());
  const ctx = { p, insp, isOut, residents, sel, patch, openViewer: (fid) => openViewer(ctx, shownIds(), fid, false), afterRefresh: null };
  startReview = () => {
    const ids = orderedFindings().map((f) => f.id);
    const first = orderedFindings().find((f) => f.review === "pending");
    if (!first) { toast("Nothing left to review"); return; }
    openViewer(ctx, ids, first.id, true);
  };

  async function refresh() {
    const fresh = (await api(`/api/estates/inspections/${iid}`)).inspection;
    Object.assign(insp, fresh);
    draw();
    if (ctx.afterRefresh) ctx.afterRefresh();
  }
  // One finding edit with an Undo in the toast. Returns true when it saved.
  async function patch(fid, body, undoBody, msg) {
    try {
      await api(`/api/estates/inspections/${iid}/findings/${fid}`, { method: "PATCH", body });
      await refresh();
      if (msg) toast(msg, "ok", undoBody ? { label: "Undo", onclick: () => patch(fid, undoBody, null, "Undone") } : null);
      return true;
    } catch (e) { toast(e.message, "err"); return false; }
  }
  async function review(ids, state) {
    if (!ids.length) return;
    const before = {};
    (insp.findings || []).filter((f) => ids.includes(f.id)).forEach((f) => (before[f.review] = before[f.review] || []).push(f.id));
    const bulk = (list, review) => api(`/api/estates/inspections/${iid}/findings`, { method: "PATCH", body: { finding_ids: list, review } });
    try {
      await bulk(ids, state);
      sel.ids.clear(); await refresh();
      toast(`${ids.length} finding${ids.length === 1 ? "" : "s"} ${state === "confirmed" ? "confirmed" : state === "dismissed" ? "dismissed" : "reset"}`, "ok",
        { label: "Undo", onclick: async () => { try { for (const [st, list] of Object.entries(before)) await bulk(list, st); await refresh(); toast("Undone"); } catch (e) { toast(e.message, "err"); } } });
    } catch (e) { toast(e.message, "err"); }
  }

  // Findings in room order; rooms the AI named that aren't in the room list still get a section.
  function roomList() {
    const names = (insp.rooms || []).map((r) => r.label);
    (insp.findings || []).forEach((f) => { if (f.room && !names.includes(f.room)) names.push(f.room); });
    if ((insp.findings || []).some((f) => !f.room)) names.push("");
    return names.map((label) => ({ label, summary: ((insp.rooms || []).find((r) => r.label === label) || {}).summary || "" }));
  }
  function orderedFindings() {
    const fs = insp.findings || [];
    return roomList().flatMap((room) => fs.filter((f) => (f.room || "") === room.label));
  }
  const matches = (f) => filter === "all" || (filter === "pending" ? f.review === "pending" : filter === "disputed" ? isDisputed(insp, f) : f.category === filter);
  const shownIds = () => orderedFindings().filter(matches).map((f) => f.id);
  function focusFinding(fid) {
    if (!matches((insp.findings || []).find((f) => f.id === fid) || {})) { filter = "all"; draw(); }
    const card = document.getElementById("f-" + fid);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.focus({ preventScroll: true });
    card.classList.remove("flash"); void card.offsetWidth; card.classList.add("flash");
  }

  function drawHead() {
    const t = insp.totals || {}, by = t.by_category || {};
    const fs = insp.findings || [];
    const disputes = fs.filter((f) => disputeOpen(insp, f)).length;
    const tile = (label, value, sub, tone) => el("div", { class: "r-tile" + (tone ? " " + tone : "") }, el("div", { class: "label", text: label }), el("div", { class: "value num", text: value }), sub ? el("div", { class: "sub", text: sub }) : null);
    rc(head,
      el("div", { class: "r-head" }, el("div", { class: "grow" }, el("div", { class: "row" }, el("h2", { text: `${KIND[insp.kind]} report`, style: { fontSize: "20px" } }), picker),
        el("div", { class: "small muted", style: { marginTop: "4px" } }, insp.sample ? el("span", { class: "tag amber", style: { marginRight: "8px" }, text: "Sample report" }) : null,
          `Processed ${ago(insp.processed_at)} · ${insp.media.length} file${insp.media.length === 1 ? "" : "s"} · ${roomList().length} rooms${residents.length ? " · " + residents.map((r) => r.name).join(", ") : ""}`)),
        el("div", { class: "row r-actions" },
          el("button", { class: "btn btn-secondary", onclick: () => copyText(shareUrl, "Share link copied") }, icon("copy"), "Copy resident link"),
          groupButton(), moreMenu())),
      el("div", { class: "r-tiles" },
        isOut ? tile("New issues", String(t.new_issues || 0), `in ${new Set(fs.filter((f) => ["new_damage", "cleaning", "missing"].includes(f.category) && f.review !== "dismissed").map((f) => f.room)).size} rooms`) : tile("Documented issues", String(by.defect || 0), "on record for move-out"),
        isOut ? tile("Est. chargeable", range(t.chargeable_low, t.chargeable_high), "confirmed + waiting on you") : tile("Rooms covered", String(roomList().length)),
        tile("Disputes", String(disputes), disputes ? "need an answer" : "none open", disputes ? "warn" : ""),
        tile(isOut ? "Not chargeable" : "Findings", String(isOut ? (by.wear_and_tear || 0) + (by.pre_existing || 0) : t.findings || 0), isOut ? "normal wear or pre-existing" : "")),
      evidencePanel(p, insp, iid, insp.evidence_record || { state: "draft" }, t),
      audioBlock(p, insp),
      insp.summary_text ? el("p", { class: "summary", text: insp.summary_text }) : null,
      (insp.warnings || []).length ? el("div", { class: "warn-box" }, insp.warnings.map((w) => el("div", { text: "• " + w }))) : null);
  }
  function groupButton() {
    if (!p.chat_id) return null;
    const b = el("button", { class: "btn btn-primary" }, icon("chat"), "Send to group");
    b.onclick = async () => { busy(b, true, "Sending…"); try { await api(`/api/estates/properties/${p.id}/report/${iid}/send`, { method: "POST" }); toast("Report link sent to the iMessage group"); } catch (e) { chertGuard(e) || toast(e.message, "err"); } finally { busy(b, false); } };
    return b;
  }
  function moreMenu() {
    return menu([
      { label: "Open resident view", ic: "ext", href: DEMO ? "#" : "/r/" + insp.share_token, target: "_blank" },
      { label: "Re-run analysis", ic: "refresh", onclick: async () => {
        if (!confirm("Re-run the analysis on this footage? Your review decisions on this report will be replaced.")) return;
        try { await api(`/api/estates/inspections/${iid}/process`, { method: "POST" }); toast("Re-running analysis"); location.hash = `#/p/${p.id}/inspections`; } catch (e) { toast(e.message, "err"); }
      } },
      { label: "Delete report", ic: "trash", danger: true, onclick: async () => {
        if (!confirm("Delete this report and its footage? This can't be undone.")) return;
        try { await api(`/api/estates/inspections/${iid}`, { method: "DELETE" }); toast("Report deleted"); location.hash = `#/p/${p.id}/inspections`; } catch (e) { toast(e.message, "err"); }
      } },
    ], "More report actions");
  }

  // Review progress: one segment per finding in room order, coloured by decision; click to jump to it.
  function drawProgress() {
    const fs = orderedFindings();
    const pending = fs.filter((f) => f.review === "pending").length;
    const decided = fs.length - pending;
    if (!fs.length) { rc(progressCard); return; }
    rc(progressCard, el("div", { class: "card r-progress" },
      el("div", { class: "rp-text" },
        el("strong", { text: pending ? `${decided} of ${fs.length} findings reviewed` : `All ${fs.length} findings reviewed` }),
        el("span", { class: "small muted", text: pending ? "Confirm or dismiss each one. Nothing reaches a resident until you finalize." : "Finalize the record to freeze it and unlock the evidence package." })),
      el("div", { class: "rp-bar", role: "group", "aria-label": "Findings by review state" }, fs.map((f, i) =>
        el("button", { class: `seg-dot ${f.review}${disputeOpen(insp, f) ? " disputed" : ""}`, type: "button", title: `${i + 1}. ${f.room ? f.room + ": " : ""}${f.description}`,
          "aria-label": `Finding ${i + 1}, ${f.review}`, onclick: () => focusFinding(f.id) }))),
      el("div", { class: "rp-legend small muted" }, legend("confirmed", "Confirmed"), legend("pending", "To review"), legend("dismissed", "Dismissed")),
      pending ? el("button", { class: "btn btn-primary", type: "button", onclick: startReview }, icon("check"), `Review ${pending} finding${pending === 1 ? "" : "s"}`, el("kbd", { text: "R" })) : null));
  }
  const legend = (cls, label) => el("span", null, el("i", { class: "seg-dot " + cls, "aria-hidden": "true" }), label);

  function drawAside() {
    const fs = orderedFindings();
    const section = (key, title, extra, ...kids) => {
      const d = el("details", { class: "r-sec card", open: asideOpen[key] || null }, el("summary", null, el("strong", { text: title }), extra, el("span", { class: "chev" }, icon("chev", 14))), ...kids);
      d.addEventListener("toggle", () => { asideOpen[key] = d.open; });
      return d;
    };
    const parts = [];
    if (isOut) {
      const items = fs.filter(chargeable);
      const conf = items.filter((f) => f.review === "confirmed"), pend = items.filter((f) => f.review === "pending");
      const sum = (list) => [list.reduce((a, f) => a + (f.cost.low || 0), 0), list.reduce((a, f) => a + (f.cost.high || 0), 0)];
      const [cl, ch] = sum(conf), [pl, ph] = sum(pend);
      // Who pays: split each live charge by its responsibility.
      const buckets = new Map();
      const add = (key, name, lo, hi) => { const b = buckets.get(key) || { name, lo: 0, hi: 0, n: 0 }; b.lo += lo; b.hi += hi; b.n += 1; buckets.set(key, b); };
      items.forEach((f) => {
        const v = chargeValue(f), r = f.responsibility || {};
        if (v.startsWith("r:")) add(v, (residents.find((x) => "r:" + x.id === v) || {}).name || "Resident", f.cost.low, f.cost.high);
        else if (v === "shared") { const ids = r.resident_ids || []; ids.forEach((id) => add("r:" + id, ((residents.find((x) => x.id === id) || {}).name || "Resident"), Math.round(f.cost.low / ids.length), Math.round(f.cost.high / ids.length))); }
        else if (v === "property") add("property", "Property absorbs", f.cost.low, f.cost.high);
        else add("none", "Not assigned yet", f.cost.low, f.cost.high);
      });
      const rec = insp.evidence_record || { state: "draft" };
      parts.push(section("statement", "Draft statement",
        el("span", { class: "tag " + (rec.state === "finalized" ? "green" : "amber"), text: rec.state === "finalized" ? `Final v${rec.version}` : "Draft" }),
        el("div", { class: "st-totals" },
          el("div", null, el("span", { class: "muted", text: "Confirmed" }), el("b", { class: "num", text: conf.length ? range(cl, ch) : "$0" })),
          el("div", null, el("span", { class: "muted", text: `Waiting on you${pend.length ? " (" + pend.length + ")" : ""}` }), el("b", { class: "num muted", text: pend.length ? range(pl, ph) : "$0" }))),
        items.length ? el("ul", { class: "st-lines" }, items.map((f) =>
          el("li", null, el("button", { type: "button", onclick: () => focusFinding(f.id) },
            el("span", { class: "st-ic " + f.review, "aria-label": f.review }, icon(f.review === "confirmed" ? "check" : "clock", 12)),
            el("span", { class: "st-t" }, el("span", { class: "d", text: f.description }), el("span", { class: "small muted", text: [f.room, (CAT[f.category] || [""])[0]].filter(Boolean).join(" · ") }),
              disputeOpen(insp, f) ? el("span", { class: "tag red st-flag" }, icon("flag", 11), "Disputed") : null),
            el("span", { class: "num st-amt", text: range(f.cost.low, f.cost.high) })))))
          : el("p", { class: "small muted", style: { margin: "8px 0 0" }, text: "No chargeable items. Normal wear and anything already on the move-in record are never charged." }),
        buckets.size ? el("div", { class: "st-who" }, el("div", { class: "k", text: "Who pays" }),
          [...buckets.entries()].map(([key, b]) => el("div", { class: "st-row" + (key === "none" ? " unassigned" : "") },
            el("span", { text: b.name }), el("span", { class: "small muted", text: `${b.n} item${b.n === 1 ? "" : "s"}` }), el("span", { class: "grow" }), el("b", { class: "num", text: range(b.lo, b.hi) })))) : null,
        residents.length && buckets.has("none") ? el("p", { class: "st-hint", text: "Set “Who pays” on each item to split charges between residents." }) : null));
    }
    parts.push(section("rooms", "Rooms", el("span", { class: "small muted", text: String(roomList().length) }),
      el("ul", { class: "room-nav" }, roomList().map((room) => {
        const rf = fs.filter((f) => (f.room || "") === room.label), pend = rf.filter((f) => f.review === "pending").length;
        return el("li", null, el("button", { type: "button", onclick: () => { const s = document.getElementById(roomId(room.label)); if (s) s.scrollIntoView({ behavior: "smooth", block: "start" }); } },
          el("span", { text: room.label || "Other" }), el("span", { class: "grow" }),
          pend ? el("span", { class: "tag amber", text: `${pend} to review` }) : rf.length ? el("span", { class: "small muted", text: `${rf.length} finding${rf.length === 1 ? "" : "s"}` }) : el("span", { class: "small muted", text: "clear" })));
      }))));
    rc(aside, ...parts);
  }
  const roomId = (label) => "room-" + String(label || "other").toLowerCase().replace(/[^a-z0-9]+/g, "-");

  function draw() {
    drawHead();
    drawProgress();
    drawAside();
    const findings = insp.findings || [];
    const cats = [...new Set(findings.map((f) => f.category))];
    const disputed = findings.filter((f) => isDisputed(insp, f));
    const pending = findings.filter((f) => f.review === "pending");
    const options = [["all", "All", findings.length], ["pending", "To review", pending.length], ...(disputed.length ? [["disputed", "Disputed", disputed.length]] : []),
      ...cats.map((c) => [c, (CAT[c] || [c])[0], findings.filter((f) => f.category === c).length])];
    const chipsRow = el("div", { class: "filters", style: { margin: 0 } }, options.map(([k, label, n]) => el("button", { class: "chip", type: "button", "aria-pressed": String(filter === k), onclick: () => { filter = k; draw(); } }, label, el("span", { class: "n", text: String(n) }))));
    const confirmAll = pending.length > 1 ? el("button", { class: "btn btn-secondary btn-sm", type: "button" }, icon("check", 14), `Confirm all ${pending.length}`) : null;
    if (confirmAll) confirmAll.onclick = () => { if (confirm(`Confirm all ${pending.length} findings still waiting for review?`)) review(pending.map((f) => f.id), "confirmed"); };
    rc(filtersBar, chipsRow, el("span", { class: "grow" }), confirmAll);
    const rank = (f) => (f.review === "dismissed" ? 1 : 0);
    rc(roomsWrap, ...roomList().map((room) => {
      const fs = findings.filter((f) => (f.room || "") === room.label && matches(f)).sort((a, b) => rank(a) - rank(b));
      if (!fs.length && filter !== "all") return null;
      return el("section", { class: "room", id: roomId(room.label) },
        el("div", { class: "room-head" }, el("h2", { text: room.label || "Other" }), el("span", { class: "small muted", text: room.summary || "" })),
        fs.length ? el("div", { class: "findings" }, fs.map((f) => findingCard(ctx, f)))
          : el("div", { class: "room-clear" }, icon("check", 14), "No issues found in this room."));
    }).filter(Boolean));
    if (filter !== "all" && !roomsWrap.children.length) put(roomsWrap, emptyState("check", "Nothing here", "No findings match this filter."));
    bulkbar(sel.size,
      el("button", { class: "btn btn-secondary btn-sm", type: "button", onclick: () => review([...sel.ids], "confirmed") }, icon("check", 14), "Confirm"),
      el("button", { class: "btn btn-secondary btn-sm", type: "button", onclick: () => review([...sel.ids], "dismissed") }, icon("x", 14), "Dismiss"),
      el("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => sel.clear() }, "Clear"));
  }
  draw();
}

