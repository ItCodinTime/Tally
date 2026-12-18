// One finding: before/after evidence, inline review (category, cost, who pays, staff note) and dispute handling.
// `ctx` comes from report.js: { insp, isOut, residents, sel, patch, review, openViewer }.
import { el, icon, rc } from "../core/dom.js";
import { CAT, ago, cap, mmss, range } from "../core/format.js";
import { assetUrl } from "../core/api.js";
import { checkbox } from "../ui/list.js";

const ORDER_OUT = ["new_damage", "cleaning", "missing", "pre_existing", "wear_and_tear"];
const ORDER_IN = ["defect", "pre_existing", "wear_and_tear", "cleaning", "missing"];
export const CHARGEABLE = ["new_damage", "cleaning", "missing"];

export const isDisputed = (insp, f) => ((insp.responses || {})[f.id] || {}).response === "dispute";
// A dispute is open until staff review the finding again after the resident responded.
export function disputeOpen(insp, f) {
  const r = (insp.responses || {})[f.id];
  return !!r && r.response === "dispute" && !(f.reviewed_at && r.at && f.reviewed_at > r.at);
}
export const chargeable = (f) => f.review !== "dismissed" && !!(f.cost || {}).chargeable;

// Who pays: the select value for a finding's responsibility, and the label for it.
export function chargeValue(f) {
  const r = f.responsibility || {};
  if (r.scope === "resident" && r.resident_ids && r.resident_ids[0]) return "r:" + r.resident_ids[0];
  return ["shared", "property"].includes(r.scope) ? r.scope : "undetermined";
}
export function chargeBody(ctx, value) {
  if (value.startsWith("r:")) return { scope: "resident", resident_ids: [value.slice(2)] };
  if (value === "shared") return { scope: "shared", resident_ids: ctx.residents.map((r) => r.id) };
  return { scope: value, resident_ids: [] };
}
export function chargeOptions(ctx) {
  return [["undetermined", "Not assigned yet"], ...ctx.residents.map((r) => ["r:" + r.id, r.name]),
    ...(ctx.residents.length > 1 ? [["shared", `Split ${ctx.residents.length} ways`]] : []), ["property", "Property absorbs it"]];
}

export function compareView(token, f, large = false) {
  const after = f.after && f.after.image, before = f.before && f.before.image;
  if (after && before) {
    const box = el("div", { class: "cmp" + (large ? " lg" : "") },
      el("img", { src: assetUrl(token, "evidence", before), alt: "Move-in evidence", loading: "lazy", draggable: "false" }),
      el("img", { class: "after", src: assetUrl(token, "evidence", after), alt: "Move-out evidence", loading: "lazy", draggable: "false" }),
      el("span", { class: "handle" }), el("span", { class: "lab l", text: "Move-in" }), el("span", { class: "lab r", text: "Move-out" }));
    const input = el("input", { type: "range", min: "0", max: "100", value: "50", "aria-label": "Slide between move-in and move-out" });
    input.oninput = () => box.style.setProperty("--x", input.value + "%");
    box.append(input);
    box.setX = (v) => { input.value = String(v); input.oninput(); };
    return box;
  }
  const img = after || before;
  return img ? el("div", { class: "single" + (large ? " lg" : "") }, el("img", { src: assetUrl(token, "evidence", img), alt: "Evidence photo", loading: "lazy" }))
    : el("div", { class: "single placeholder-img" + (large ? " lg" : "") }, icon("image", 30));
}

// Category as an editable tag: changing it re-estimates the cost on the server.
export function categorySelect(ctx, f) {
  const order = ctx.isOut ? ORDER_OUT : ORDER_IN;
  const keys = order.includes(f.category) ? order : [f.category, ...order];
  const [, tone] = CAT[f.category] || [f.category, ""];
  const s = el("select", { class: "cat-select tag " + tone, "aria-label": "Category", title: "Reclassify" },
    keys.map((k) => el("option", { value: k, text: (CAT[k] || [k])[0], selected: k === f.category ? true : null })));
  s.onchange = () => ctx.patch(f.id, { category: s.value }, { category: f.category }, `Reclassified as ${(CAT[s.value] || [s.value])[0]}`);
  return s;
}

export function chargeSelect(ctx, f) {
  const s = el("select", { class: "input charge-select", "aria-label": "Who pays" },
    chargeOptions(ctx).map(([v, l]) => el("option", { value: v, text: l, selected: v === chargeValue(f) ? true : null })));
  s.onchange = () => {
    const prev = f.responsibility || { scope: "undetermined", resident_ids: [] };
    ctx.patch(f.id, { responsibility: chargeBody(ctx, s.value) }, { responsibility: prev }, "Updated who pays");
  };
  return s;
}

// Cost shown as a button; click turns it into a small inline editor (Enter saves, Esc cancels).
export function costEditor(ctx, f) {
  const c = f.cost || {};
  const wrap = el("div", { class: "cost-edit" });
  const show = () => rc(wrap,
    el("button", { class: "cost-btn" + (c.chargeable ? "" : " zero"), type: "button", title: "Edit cost", onclick: edit },
      el("span", { class: "num", text: c.chargeable ? range(c.low, c.high) : "$0" }), icon("dots", 13)),
    el("span", { class: "basis", text: c.basis || "" }));
  function edit() {
    const low = el("input", { class: "input num", type: "number", min: "0", step: "5", value: c.chargeable ? c.low : 0, "aria-label": "Low estimate" });
    const high = el("input", { class: "input num", type: "number", min: "0", step: "5", value: c.chargeable ? c.high : 0, "aria-label": "High estimate" });
    const save = async (lo, hi) => {
      lo = Math.max(0, Math.round(+lo || 0)); hi = Math.max(lo, Math.round(+hi || 0));
      await ctx.patch(f.id, { cost_low: lo, cost_high: hi }, c.chargeable ? { cost_low: c.low, cost_high: c.high } : { cost_low: 0, cost_high: 0 },
        lo || hi ? `Cost set to ${range(lo, hi)}` : "Marked not chargeable");
    };
    const form = el("form", { class: "cost-form", onsubmit: (e) => { e.preventDefault(); save(low.value, high.value); } },
      el("span", { class: "muted", text: "$" }), low, el("span", { class: "muted", text: "–" }), high,
      el("button", { class: "btn btn-primary btn-sm", type: "submit" }, "Save"),
      el("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => save(0, 0) }, "Not chargeable"),
      el("button", { class: "btn btn-ghost btn-sm icon-only", type: "button", "aria-label": "Cancel", onclick: show }, icon("x", 14)));
    form.onkeydown = (e) => { if (e.key === "Escape") { e.stopPropagation(); show(); } };
    rc(wrap, form);
    low.focus(); low.select();
  }
  wrap.edit = edit;
  show();
  return wrap;
}

// Staff note: not shown on the resident page, but kept in the evidence record (manifest + PDF data).
export function noteBlock(ctx, f, startOpen = false) {
  const wrap = el("div", { class: "note-wrap" });
  const show = () => rc(wrap, f.note ? el("button", { class: "staff-note", type: "button", title: "Edit note", onclick: edit },
    el("span", { class: "k", text: "Staff note · in the evidence record" }), el("span", { text: f.note })) : null);
  function edit() {
    const ta = el("textarea", { class: "input", rows: "2", maxlength: "400", placeholder: "What you checked, who you spoke to…" });
    ta.value = f.note || "";
    const save = () => ctx.patch(f.id, { note: ta.value.trim() }, { note: f.note || "" }, ta.value.trim() ? "Note saved" : "Note removed");
    ta.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save(); if (e.key === "Escape") { e.stopPropagation(); show(); } };
    rc(wrap, el("div", { class: "note-form" }, ta, el("div", { class: "row" },
      el("span", { class: "small muted grow", text: "Not shown on the resident page; kept in the evidence record. ⌘↵ saves." }),
      el("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: show }, "Cancel"),
      el("button", { class: "btn btn-primary btn-sm", type: "button", onclick: save }, "Save note"))));
    ta.focus();
  }
  wrap.edit = edit;
  startOpen ? edit() : show();
  return wrap;
}

export function disputeBanner(ctx, f) {
  const r = (ctx.insp.responses || {})[f.id];
  if (!r) return null;
  const who = `${r.respondent_name || "The resident"}${r.identity_status === "verified_imessage" ? " (verified by iMessage)" : ""}`;
  if (r.response !== "dispute") return el("div", { class: "resp ack" }, icon("check", 14), el("span", null, el("b", { text: "Acknowledged" }), ` by ${who}${r.note ? ": “" + r.note + "”" : ""}`));
  const open = disputeOpen(ctx.insp, f);
  return el("div", { class: "resp dispute" + (open ? " open" : "") },
    el("div", { class: "row", style: { gap: "6px" } }, icon("flag", 14), el("b", { text: open ? "Disputed" : "Dispute answered" }),
      el("span", { class: "muted small", text: `${who}${r.at ? " · " + ago(r.at) : ""}` })),
    r.note ? el("div", { class: "q", text: "“" + r.note + "”" }) : null,
    open ? el("div", { class: "row", style: { gap: "6px" } },
      el("button", { class: "btn btn-secondary btn-sm", type: "button", onclick: () => ctx.patch(f.id, { review: "confirmed" }, { review: f.review }, "Charge kept; the dispute is answered") }, icon("check", 14), "Keep charge"),
      el("button", { class: "btn btn-secondary btn-sm", type: "button", onclick: () => ctx.patch(f.id, { review: "dismissed" }, { review: f.review }, "Charge dropped; the dispute is answered") }, icon("x", 14), "Drop charge"))
      : el("div", { class: "small muted", text: f.review === "dismissed" ? "You dropped this charge." : "You kept this charge." }));
}

export function reviewedBy(f) {
  if (f.review === "pending") return null;
  const verb = f.review === "confirmed" ? "Confirmed" : "Dismissed";
  return el("div", { class: "f-by" }, `${verb}${f.reviewed_by ? " by " + f.reviewed_by : ""}${f.reviewed_at ? " · " + ago(f.reviewed_at) : ""}`);
}

export function statusTag(f) {
  if (f.review === "confirmed") return el("span", { class: "tag green" }, icon("check", 12), "Confirmed");
  if (f.review === "dismissed") return el("span", { class: "tag", text: "Dismissed" });
  return el("span", { class: "tag amber", text: "To review" });
}

export function findingCard(ctx, f) {
  const { insp, sel } = ctx;
  const ts = f.timestamp && f.timestamp.t != null ? f.timestamp.t : null;
  const note = noteBlock(ctx, f);
  const toggle = (state, label, ic) => el("button", { class: "seg-btn", type: "button", "aria-pressed": String(f.review === state),
    onclick: () => ctx.patch(f.id, { review: f.review === state ? "pending" : state }, { review: f.review },
      f.review === state ? "Moved back to review" : state === "confirmed" ? "Finding confirmed" : "Finding dismissed") }, icon(ic, 14), label);
  const media = compareView(insp.share_token, f);
  const card = el("article", { class: "card finding" + (f.review === "dismissed" ? " dismissed" : "") + (sel.has(f.id) ? " selected" : "") + (disputeOpen(insp, f) ? " disputed" : ""),
    id: "f-" + f.id, "data-fid": f.id, tabindex: "-1" },
    el("label", { class: "pick", title: "Select for bulk review" }, checkbox(sel.has(f.id), (on) => sel.toggle(f.id, on), "Select finding")),
    el("div", { class: "media" }, media,
      el("button", { class: "expand", type: "button", "aria-label": "Open in the large viewer", title: "Open large", onclick: () => ctx.openViewer(f.id) }, icon("expand", 14))),
    el("div", { class: "body" },
      disputeBanner(ctx, f),
      el("div", { class: "f-tags" }, categorySelect(ctx, f), el("span", { class: "tag", text: cap(f.severity) }),
        f.item ? el("span", { class: "tag", text: f.item }) : null,
        ts != null ? el("span", { class: "tag", title: "Where it appears in the walkthrough video" }, icon("video", 12), mmss(ts)) : null,
        statusTag(f)),
      el("div", { class: "desc", text: f.description }),
      f.reason ? el("div", { class: "why", text: f.reason }) : null,
      f.narration ? el("div", { class: "quote", text: "“" + f.narration + "”" }) : null,
      note,
      el("div", { class: "cost" }, costEditor(ctx, f), el("span", { class: "grow" }),
        el("span", { class: "conf", title: "How sure the AI is" }, confDots(f.confidence), `${Math.round((f.confidence || 0) * 100)}%`)),
      ctx.isOut && chargeable(f) ? el("label", { class: "charge" }, el("span", { class: "small muted", text: "Who pays" }), chargeSelect(ctx, f)) : null,
      reviewedBy(f)),
    el("div", { class: "actions" },
      el("div", { class: "seg", role: "group", "aria-label": "Review" }, toggle("confirmed", "Confirm", "check"), toggle("dismissed", "Dismiss", "x")),
      el("button", { class: "btn btn-ghost btn-sm", type: "button", title: "Add a staff note", onclick: () => note.edit() }, icon("chat", 14), f.note ? "Edit note" : "Note")));
  return card;
}

function confDots(c) {
  const n = Math.round((c || 0) * 5);
  return el("span", { class: "dots5", "aria-hidden": "true" }, Array.from({ length: 5 }, (_, i) => el("i", { class: i < n ? "on" : "" })));
}
