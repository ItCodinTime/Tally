// Full-screen viewer for findings. In review mode it walks the findings still waiting for a decision
// and moves on after each one; otherwise it browses every finding shown on the page.
// Keys: C confirm · D dismiss · U back to review · J/→ next · K/← previous · 1/2/3 move-in/split/move-out · E cost · N note · Esc close
import { el, icon, rc } from "../core/dom.js";
import { CAT, cap, mmss, range } from "../core/format.js";
import { categorySelect, chargeSelect, chargeable, compareView, costEditor, disputeBanner, noteBlock, reviewedBy, statusTag } from "./report-finding.js";
import { finalizeRecord } from "./report-record.js";

export function openViewer(ctx, ids, startId, queue = false) {
  if (!ids.length) return;
  let idx = Math.max(0, ids.indexOf(startId));
  let done = false;
  let cost = null, note = null, media = null;
  const opener = document.activeElement;
  const root = el("div", { class: "viewer", role: "dialog", "aria-modal": "true", "aria-label": queue ? "Review findings" : "Finding viewer", tabindex: "-1" });
  document.body.append(root);
  document.body.classList.add("no-scroll");
  const find = (id) => (ctx.insp.findings || []).find((f) => f.id === id);

  function close() {
    if (!root.isConnected) return;
    root.remove();
    document.body.classList.remove("no-scroll");
    document.removeEventListener("keydown", onKey, true);
    removeEventListener("hashchange", close);
    ctx.afterRefresh = null;
    const card = document.getElementById("f-" + ids[idx]);
    if (card) { card.scrollIntoView({ block: "center" }); card.focus({ preventScroll: true }); }
    else if (opener && opener.focus) opener.focus();
  }
  const go = (j) => { idx = (j + ids.length) % ids.length; done = false; render(); };
  function nextPending() {
    for (let k = 1; k <= ids.length; k++) {
      const j = (idx + k) % ids.length, f = find(ids[j]);
      if (f && f.review === "pending") { idx = j; render(); return; }
    }
    done = true; render();
  }
  async function decide(state) {
    const f = find(ids[idx]);
    if (!f) return;
    const next = f.review === state && !queue ? "pending" : state;
    const ok = await ctx.patch(f.id, { review: next }, { review: f.review },
      next === "confirmed" ? "Finding confirmed" : next === "dismissed" ? "Finding dismissed" : "Moved back to review");
    if (ok && queue && next !== "pending") nextPending();
  }

  function onKey(e) {
    if (!root.isConnected) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if (e.key === "Escape") { if (!typing) { e.preventDefault(); close(); } return; }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const act = {
      c: () => !done && decide("confirmed"), d: () => !done && decide("dismissed"),
      u: () => { const f = find(ids[idx]); if (f && !done) ctx.patch(f.id, { review: "pending" }, { review: f.review }, "Moved back to review"); },
      j: () => go(idx + 1), arrowright: () => go(idx + 1), k: () => go(idx - 1), arrowleft: () => go(idx - 1),
      1: () => media && media.setX && media.setX(100), 2: () => media && media.setX && media.setX(50), 3: () => media && media.setX && media.setX(0),
      e: () => cost && cost.edit(), n: () => note && note.edit(),
    }[k];
    if (act) { e.preventDefault(); act(); }
  }
  document.addEventListener("keydown", onKey, true);
  addEventListener("hashchange", close); // back button or a link closes the viewer with the page
  ctx.afterRefresh = () => render();

  function progress() {
    return el("div", { class: "v-prog", role: "group", "aria-label": "Findings" }, ids.map((id, j) => {
      const f = find(id) || {};
      return el("button", { class: `seg-dot ${f.review || ""}${j === idx && !done ? " cur" : ""}`, type: "button",
        title: `${j + 1}. ${f.description || ""} (${f.review || ""})`, "aria-label": `Finding ${j + 1}: ${f.review}`, onclick: () => go(j) });
    }));
  }

  function completion() {
    const fs = ctx.insp.findings || [], t = ctx.insp.totals || {};
    const rec = ctx.insp.evidence_record || { state: "draft" };
    const conf = fs.filter((f) => f.review === "confirmed").length, dis = fs.filter((f) => f.review === "dismissed").length;
    return el("div", { class: "v-done" },
      el("div", { class: "done-ic" }, icon("check", 26)),
      el("h2", { text: "Every finding is reviewed" }),
      el("p", { class: "muted", text: `${conf} confirmed · ${dis} dismissed${ctx.isOut ? " · " + range(t.chargeable_low, t.chargeable_high) + " chargeable" : ""}` }),
      el("div", { class: "row", style: { justifyContent: "center", gap: "8px" } },
        el("button", { class: "btn btn-secondary", type: "button", onclick: close }, "Back to report"),
        rec.state !== "finalized" ? el("button", { class: "btn btn-primary", type: "button", onclick: () => { close(); finalizeRecord(ctx.p, ctx.insp.id, rec); } }, icon("check"), "Finalize record") : null));
  }

  function render() {
    const f = find(ids[idx]);
    if (!f) { close(); return; }
    const [catLabel] = CAT[f.category] || [f.category];
    const pendingLeft = ids.filter((id) => (find(id) || {}).review === "pending").length;
    const head = el("div", { class: "v-top" },
      el("div", { class: "v-title" }, el("strong", { text: queue ? "Review" : "Findings" }),
        el("span", { class: "muted", text: done ? "Done" : `${idx + 1} of ${ids.length}${queue ? ` · ${pendingLeft} left` : ""}` })),
      progress(),
      el("button", { class: "btn btn-ghost icon-only", type: "button", "aria-label": "Close (Esc)", title: "Close (Esc)", onclick: close }, icon("x")));
    if (done) { cost = note = media = null; rc(root, head, completion()); return; }

    media = compareView(ctx.insp.share_token, f, true);
    cost = costEditor(ctx, f);
    note = noteBlock(ctx, f);
    const ts = f.timestamp && f.timestamp.t != null ? f.timestamp.t : null;
    const split = media.setX ? el("div", { class: "v-cmp-btns seg", role: "group", "aria-label": "Compare" },
      [["Move-in", 100, "1"], ["Split", 50, "2"], ["Move-out", 0, "3"]].map(([l, v, key]) =>
        el("button", { class: "seg-btn", type: "button", title: `${l} (${key})`, onclick: () => media.setX(v) }, l))) : null;
    const toggle = (state, label, ic, key) => el("button", { class: "btn v-act " + (state === "confirmed" ? "btn-primary" : "btn-secondary"), type: "button",
      "aria-pressed": String(f.review === state), onclick: () => decide(state) }, icon(ic, 16), label, el("kbd", { text: key }));
    rc(root, head,
      el("div", { class: "v-main" },
        el("div", { class: "v-media" }, media, split),
        el("aside", { class: "v-side" },
          el("div", { class: "v-room" }, el("span", { class: "muted", text: f.room || "" }), ts != null ? el("span", { class: "tag" }, icon("video", 12), mmss(ts)) : null, statusTag(f)),
          el("h3", { class: "v-desc", text: f.description }),
          f.reason ? el("p", { class: "why", text: f.reason }) : null,
          f.narration ? el("div", { class: "quote", text: "“" + f.narration + "”" }) : null,
          disputeBanner(ctx, f),
          el("dl", { class: "v-fields" },
            el("dt", { text: "Category" }), el("dd", null, categorySelect(ctx, f), el("span", { class: "tag", text: cap(f.severity) })),
            el("dt", { text: "Cost" }), el("dd", null, cost),
            ctx.isOut && chargeable(f) ? [el("dt", { text: "Who pays" }), el("dd", null, chargeSelect(ctx, f))] : null,
            el("dt", { text: "AI confidence" }), el("dd", { text: `${Math.round((f.confidence || 0) * 100)}% sure this is ${catLabel.toLowerCase()}` })),
          note,
          f.note ? null : el("button", { class: "btn btn-ghost btn-sm", type: "button", style: { alignSelf: "flex-start" }, onclick: () => note.edit() }, icon("chat", 14), "Add staff note", el("kbd", { text: "N" })),
          reviewedBy(f))),
      el("div", { class: "v-foot" },
        el("button", { class: "btn btn-ghost", type: "button", onclick: () => go(idx - 1), "aria-label": "Previous finding" }, el("span", { class: "flip" }, icon("arrow", 16)), el("span", { class: "hide-sm", text: "Previous" }), el("kbd", { text: "K" })),
        el("span", { class: "grow" }),
        toggle("dismissed", "Dismiss", "x", "D"), toggle("confirmed", "Confirm", "check", "C"),
        el("span", { class: "grow" }),
        el("button", { class: "btn btn-ghost", type: "button", onclick: () => go(idx + 1), "aria-label": "Next finding" }, el("span", { class: "hide-sm", text: "Next" }), el("kbd", { text: "J" }), icon("arrow", 16))));
    if (!root.contains(document.activeElement) || document.activeElement === document.body) root.focus({ preventScroll: true });
  }
  render();
  return { close };
}
