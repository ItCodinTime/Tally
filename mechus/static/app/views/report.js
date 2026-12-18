// One inspection report: totals, evidence record, audio summary and finding review (single or bulk).
import { $, el, icon, put, rc } from "../core/dom.js";
import { CAT, KIND, LANGS, ago, cap, mmss, range } from "../core/format.js";
import { api, assetUrl, chertGuard, downloadProtected } from "../core/api.js";
import { busy, copyText, toast } from "../core/toast.js";
import { DEMO, S, apiUrl, rerender } from "../core/state.js";
import { emptyState } from "../ui/common.js";
import { bulkbar, checkbox, selection } from "../ui/list.js";

export async function renderReport(body, p, insps, iid) {
  if (!iid) { put(body, emptyState("doc", "No finished reports yet", "Process an inspection and the report appears here.")); return; }
  const insp = (await api(`/api/estates/inspections/${iid}`)).inspection;
  const ready = insps.filter((i) => i.status === "ready");
  const picker = ready.length > 1 ? el("select", { class: "input", style: { width: "auto" }, "aria-label": "Choose report", onchange: (e) => (location.hash = `#/p/${p.id}/report/${e.target.value}`) },
    ready.map((i) => el("option", { value: i.id, selected: i.id === iid ? true : null, text: `${KIND[i.kind]} · ${new Date((i.processed_at || i.created_at) * 1000).toLocaleDateString()}` }))) : null;
  const shareUrl = location.origin + "/r/" + insp.share_token;
  const groupBtn = p.chat_id ? el("button", { class: "btn btn-secondary" }, icon("chat"), "Send to group") : null;
  if (groupBtn) groupBtn.onclick = async () => { busy(groupBtn, true, "Sending…"); try { await api(`/api/estates/properties/${p.id}/report/${iid}/send`, { method: "POST" }); toast("Report link sent to the iMessage group"); } catch (e) { chertGuard(e) || toast(e.message, "err"); } finally { busy(groupBtn, false); } };
  const head = el("div");
  const filters = el("div", { class: "filters", style: { margin: 0 } });
  const reviewBar = el("div", { class: "review-bar" });
  const roomsWrap = el("div");
  put(body, head, reviewBar, roomsWrap);

  let filter = "all";
  const sel = selection(() => draw());
  const refresh = async () => { const fresh = (await api(`/api/estates/inspections/${iid}`)).inspection; Object.assign(insp, fresh); draw(); };

  async function review(ids, state) {
    if (!ids.length) return;
    try {
      await api(`/api/estates/inspections/${iid}/findings`, { method: "PATCH", body: { finding_ids: ids, review: state } });
      toast(`${ids.length} finding${ids.length === 1 ? "" : "s"} ${state === "confirmed" ? "confirmed" : state === "dismissed" ? "dismissed" : "reset"}`);
      sel.ids.clear(); await refresh();
    } catch (e) { toast(e.message, "err"); }
  }

  function drawHead() {
    const t = insp.totals || {}, isOut = insp.kind === "move_out", by = t.by_category || {};
    const tile = (label, value) => el("div", { class: "r-tile" }, el("div", { class: "label", text: label }), el("div", { class: "value num", text: value }));
    rc(head,
      el("div", { class: "r-head" }, el("div", { class: "grow" }, el("div", { class: "row" }, el("h2", { text: `${KIND[insp.kind]} report`, style: { fontSize: "20px" } }), picker),
        el("div", { class: "small muted", style: { marginTop: "4px" } }, insp.sample ? el("span", { class: "tag amber", style: { marginRight: "8px" }, text: "Sample report" }) : null, `Processed ${ago(insp.processed_at)} · ${insp.media.length} file${insp.media.length === 1 ? "" : "s"} · ${(insp.rooms || []).length} rooms`)),
        el("div", { class: "row" },
          el("button", { class: "btn btn-ghost", onclick: () => copyText(shareUrl, "Share link copied") }, icon("copy"), "Copy link"),
          el("a", { class: "btn btn-ghost", href: DEMO ? "#" : "/r/" + insp.share_token, target: "_blank", rel: "noopener" }, icon("ext"), "Open"),
          moreMenu(), groupBtn)),
      el("div", { class: "r-tiles" },
        isOut ? tile("New issues", String(t.new_issues || 0)) : tile("Documented issues", String(by.defect || 0)),
        isOut ? tile("Est. chargeable", range(t.chargeable_low, t.chargeable_high)) : tile("Rooms", String((insp.rooms || []).length)),
        tile("To review", String(t.pending_review || 0)),
        tile(isOut ? "Not chargeable" : "Findings", String(isOut ? (by.wear_and_tear || 0) + (by.pre_existing || 0) : t.findings || 0))),
      evidencePanel(p, insp, iid, insp.evidence_record || { state: "draft" }, t),
      audioBlock(p, insp),
      insp.summary_text ? el("p", { class: "summary", text: insp.summary_text }) : null,
      (insp.warnings || []).length ? el("div", { class: "warn-box" }, insp.warnings.map((w) => el("div", { text: "• " + w }))) : null);
  }
  function moreMenu() {
    const rerun = el("button", { class: "btn btn-ghost", title: "Run the AI analysis again on the same footage" }, icon("refresh"), "Re-run");
    rerun.onclick = async () => {
      if (!confirm("Re-run the analysis on this footage? Your review decisions on this report will be replaced.")) return;
      try { await api(`/api/estates/inspections/${iid}/process`, { method: "POST" }); toast("Re-running analysis"); location.hash = `#/p/${p.id}/inspections`; } catch (e) { toast(e.message, "err"); }
    };
    const del = el("button", { class: "btn btn-ghost", style: { color: "var(--red)" } }, "Delete");
    del.onclick = async () => {
      if (!confirm("Delete this report and its footage? This can't be undone.")) return;
      try { await api(`/api/estates/inspections/${iid}`, { method: "DELETE" }); toast("Report deleted"); location.hash = `#/p/${p.id}/inspections`; } catch (e) { toast(e.message, "err"); }
    };
    return [rerun, del];
  }

  function draw() {
    drawHead();
    const findings = insp.findings || [];
    const cats = [...new Set(findings.map((f) => f.category))];
    const disputed = findings.filter((f) => ((insp.responses || {})[f.id] || {}).response === "dispute");
    const pending = findings.filter((f) => f.review === "pending");
    const options = [["all", "All", findings.length], ["pending", "To review", pending.length], ...(disputed.length ? [["disputed", "Disputed", disputed.length]] : []),
      ...cats.map((c) => [c, (CAT[c] || [c])[0], findings.filter((f) => f.category === c).length])];
    rc(filters, options.map(([k, label, n]) => el("button", { class: "chip", type: "button", "aria-pressed": String(filter === k), onclick: () => { filter = k; draw(); } }, label, el("span", { class: "n", text: String(n) }))));
    const shown = findings.filter((f) => filter === "all" || (filter === "pending" ? f.review === "pending" : filter === "disputed" ? disputed.includes(f) : f.category === filter));
    const confirmAll = pending.length ? el("button", { class: "btn btn-secondary btn-sm", type: "button" }, icon("check", 14), `Confirm all ${pending.length} to review`) : null;
    if (confirmAll) confirmAll.onclick = () => { if (confirm(`Confirm all ${pending.length} findings still waiting for review?`)) review(pending.map((f) => f.id), "confirmed"); };
    rc(reviewBar, filters, el("span", { class: "grow" }), confirmAll);
    rc(roomsWrap, ...(insp.rooms || []).map((room) => {
      const fs = shown.filter((f) => f.room === room.label);
      if (!fs.length && filter !== "all") return null;
      return el("section", { class: "room" }, el("div", { class: "room-head" }, el("h2", { text: room.label }), el("span", { class: "small muted", text: room.summary || "" })),
        fs.length ? el("div", { class: "findings" }, fs.map((f) => findingCard(insp, f, sel, refresh))) : el("div", { class: "small muted", text: "No issues found in this room." }));
    }).filter(Boolean));
    bulkbar(sel.size,
      el("button", { class: "btn btn-secondary btn-sm", type: "button", onclick: () => review([...sel.ids], "confirmed") }, icon("check", 14), "Confirm"),
      el("button", { class: "btn btn-secondary btn-sm", type: "button", onclick: () => review([...sel.ids], "dismissed") }, icon("x", 14), "Dismiss"),
      el("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => sel.clear() }, "Clear"));
  }
  draw();
}

function finalizeDialog(p, iid, nextVersion) {
  const dlg = $("dlgFinalize"), form = $("finForm"), err = $("finErr"), save = $("finSave");
  form.reset();
  err.textContent = "";
  form.custodian_name.value = ((S.me && S.me.name) || (p.landlord || {}).name || "").trim();
  $("finTitle").textContent = nextVersion > 1 ? `Finalize evidence record v${nextVersion}` : "Finalize evidence record";
  save.textContent = nextVersion > 1 ? `Finalize v${nextVersion}` : "Finalize";
  return new Promise((resolve) => {
    const onSubmit = async (event) => {
      if (event.submitter && event.submitter.value === "cancel") return;
      event.preventDefault();
      if (!form.reportValidity()) return;
      err.textContent = "";
      busy(save, true, "Finalizing…");
      try {
        const result = await api(`/api/estates/inspections/${iid}/finalize`, { method: "POST", body: {
          custodian_name: form.custodian_name.value.trim(), custodian_title: form.custodian_title.value.trim(),
          notes: form.notes.value.trim(), accepted: form.accepted.checked } });
        cleanup(); dlg.close(); resolve(result);
      } catch (error) { err.textContent = error.message; } finally { busy(save, false); }
    };
    const onClose = () => { cleanup(); resolve(null); };
    const cleanup = () => { form.removeEventListener("submit", onSubmit); dlg.removeEventListener("close", onClose); };
    form.addEventListener("submit", onSubmit);
    dlg.addEventListener("close", onClose);
    dlg.showModal();
    (form.custodian_name.value ? form.notes : form.custodian_name).focus();
  });
}

function evidencePanel(p, insp, iid, rec, t) {
  const pending = t.pending_review || 0;
  const state = rec.state || "draft";
  const titles = { finalized: `Finalized evidence record v${rec.version}`, newer_draft: `Changed since v${rec.version} was finalized`, draft: "Draft evidence record" };
  const when = rec.finalized_at ? new Date(rec.finalized_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
  const meta = [];
  if (state !== "draft" && rec.custodian_name) meta.push(`Signed off by ${rec.custodian_name}${when ? " · " + when : ""}`);
  if (state === "newer_draft") meta.push("The PDF and evidence package still show v" + rec.version + ". Finalize again to capture the changes.");
  if (state === "draft") meta.push(pending ? `Review ${pending} more finding${pending === 1 ? "" : "s"}, then finalize to freeze the record and unlock the evidence package.` : "Ready to finalize. This freezes the findings, review decisions and file fingerprints.");
  if (rec.responses_after_finalization) meta.push(`${rec.responses_after_finalization} resident response${rec.responses_after_finalization === 1 ? "" : "s"} since finalization (shown as a PDF addendum)`);
  if (state !== "draft" && rec.signing === "unsigned") meta.push("Not signed: set MECHUS_REPORT_SIGNING_KEY on the server.");

  const pdfBtn = el("a", { class: "btn btn-ghost", href: DEMO ? "#" : apiUrl(`/api/estates/public/${insp.share_token}/report.pdf`), download: "" }, icon("doc"), state === "draft" ? "Draft PDF" : `PDF v${rec.version}`);
  const packageBtn = rec.version ? el("button", { class: "btn btn-ghost", disabled: DEMO || null, title: "Manifest, PDF, original files and marked-up evidence in one zip" }, icon("doc"), `Evidence package v${rec.version}`) : null;
  if (packageBtn) packageBtn.onclick = async () => {
    busy(packageBtn, true, "Preparing…");
    try { await downloadProtected(`/api/estates/inspections/${iid}/evidence-package.zip`, `tally-evidence-${iid}-v${rec.version}.zip`); }
    catch (error) { toast(error.message, "err"); } finally { busy(packageBtn, false); }
  };
  const nextVersion = (rec.version || 0) + 1;
  const finalizeBtn = state === "finalized" ? null : el("button", {
    class: "btn btn-primary", disabled: pending > 0 || DEMO || null, title: pending ? "Review every finding first" : "" }, icon("check"), state === "newer_draft" ? `Finalize v${nextVersion}` : "Finalize record");
  if (finalizeBtn) finalizeBtn.onclick = async () => {
    const result = await finalizeDialog(p, iid, nextVersion);
    if (!result) return;
    toast(`Evidence record v${result.artifact.version} finalized`);
    rerender();
  };
  return el("div", { class: "card evidence-card" },
    el("div", { class: "ev-main" },
      el("div", { class: "row" }, el("strong", { text: titles[state] || titles.draft }),
        el("span", { class: "tag " + (state === "finalized" ? "green" : state === "newer_draft" ? "red" : "amber"), text: state === "finalized" ? "Final" : state === "newer_draft" ? "Changed" : "Draft" })),
      meta.length ? el("div", { class: "ev-meta", text: meta.join(" · ") }) : null,
      rec.manifest_sha256 ? el("div", { class: "ev-hash", text: `SHA-256 ${rec.manifest_sha256}` }) : null),
    el("div", { class: "ev-actions" }, pdfBtn, packageBtn, finalizeBtn));
}

function audioBlock(p, insp) {
  const langs = Object.keys(insp.audio || {});
  const wrap = el("div", { class: "audio" });
  const lang = langs[0] || "en";
  const audio = new Audio();
  const bars = Array.from({ length: 48 }, (_, i) => el("i", { style: { height: (8 + Math.abs(Math.sin(i * 1.7) * 22) + (i % 5) * 2) + "px" } }));
  const wave = el("div", { class: "wave" }, bars);
  const play = el("button", { class: "play", "aria-label": "Play summary" }, icon("play"));
  const meta = el("div", { class: "meta" });
  const langSel = el("select", { class: "input", style: { width: "auto" }, "aria-label": "Summary language" },
    LANGS.map(([v, l]) => el("option", { value: v, text: l, selected: v === lang ? true : null })));
  const regen = el("button", { class: "btn btn-secondary btn-sm" }, icon("refresh", 14), "Voice it");
  const vn = el("button", { class: "btn btn-secondary btn-sm" }, icon("mic", 14), "Voice note to resident");
  function load(e, l) {
    if (!e) { meta.textContent = "No audio yet · ElevenLabs voices the summary"; play.disabled = true; return; }
    audio.src = assetUrl(insp.share_token, "audio", e.file); play.disabled = false;
    meta.textContent = `ElevenLabs · ${l.toUpperCase()} · ${e.duration_s}s`;
  }
  load((insp.audio || {})[lang], lang);
  play.onclick = () => audio.paused ? audio.play().catch(() => toast("Couldn't play audio", "err")) : audio.pause();
  audio.onplay = () => rc(play, icon("pause")); audio.onpause = audio.onended = () => rc(play, icon("play"));
  audio.ontimeupdate = () => { const r = audio.duration ? audio.currentTime / audio.duration : 0; bars.forEach((b, i) => b.classList.toggle("on", i / bars.length < r)); };
  wave.onclick = (e) => { if (audio.duration) { const r = (e.clientX - wave.getBoundingClientRect().left) / wave.clientWidth; audio.currentTime = r * audio.duration; } };
  regen.onclick = async () => {
    busy(regen, true, "Voicing…");
    try { const d = await api(`/api/estates/inspections/${insp.id}/audio`, { method: "POST", body: { language: langSel.value } }); (insp.audio = insp.audio || {})[langSel.value] = d.audio; load(d.audio, langSel.value); toast("Voiced with ElevenLabs"); }
    catch (e) { toast(e.message, "err"); } finally { busy(regen, false); }
  };
  vn.onclick = async () => {
    busy(vn, true, "Sending…");
    try { await api(`/api/estates/properties/${p.id}/voice-note`, { method: "POST", body: { inspection_id: insp.id, role: "tenant", language: langSel.value } }); toast("Voice note sent to the resident over iMessage"); }
    catch (e) { chertGuard(e) || toast(e.message, "err"); } finally { busy(vn, false); }
  };
  wrap.append(play, wave, el("div", null, el("div", { class: "small", style: { fontWeight: 600 }, text: "Audio summary" }), meta), langSel, regen, vn);
  return wrap;
}

function compareView(token, f) {
  const after = f.after && f.after.image, before = f.before && f.before.image;
  if (after && before) {
    const box = el("div", { class: "cmp" },
      el("img", { src: assetUrl(token, "evidence", before), alt: "Move-in", loading: "lazy" }),
      el("img", { class: "after", src: assetUrl(token, "evidence", after), alt: "Move-out", loading: "lazy" }),
      el("span", { class: "handle" }), el("span", { class: "lab l", text: "Move-in" }), el("span", { class: "lab r", text: "Move-out" }));
    const input = el("input", { type: "range", min: "0", max: "100", value: "50", "aria-label": "Compare move-in and move-out" });
    input.oninput = () => box.style.setProperty("--x", input.value + "%");
    box.append(input);
    return box;
  }
  const img = after || before;
  return img ? el("div", { class: "single", style: { backgroundImage: `url("${assetUrl(token, "evidence", img)}")` } }) : el("div", { class: "single placeholder-img" }, icon("image", 30));
}

function findingCard(insp, f, sel, refresh) {
  const [label, tone] = CAT[f.category] || [f.category, ""];
  const c = f.cost || {};
  const ts = f.timestamp && f.timestamp.t != null ? f.timestamp.t : null;
  const resp = (insp.responses || {})[f.id];
  const card = el("div", { class: "card finding" + (f.review === "dismissed" ? " dismissed" : "") + (sel.has(f.id) ? " selected" : "") },
    el("label", { class: "pick", title: "Select for bulk review" }, checkbox(sel.has(f.id), (on) => sel.toggle(f.id, on), "Select finding")),
    compareView(insp.share_token, f),
    el("div", { class: "body" },
      el("div", { class: "row", style: { gap: "6px" } }, el("span", { class: "tag " + tone }, el("span", { class: "d" }), label),
        el("span", { class: "tag", text: cap(f.severity) }), f.item ? el("span", { class: "tag", text: f.item }) : null,
        ts != null ? el("span", { class: "tag", title: "Where it appears in the video" }, icon("video", 12), mmss(ts)) : null,
        f.review === "confirmed" ? el("span", { class: "tag green" }, icon("check", 12), "Confirmed") : null,
        f.review === "pending" ? el("span", { class: "tag amber", text: "To review" }) : null),
      el("div", { class: "desc", text: f.description }),
      f.reason ? el("div", { class: "why", text: f.reason }) : null,
      f.narration ? el("div", { class: "quote", text: "“" + f.narration + "”" }) : null,
      resp ? el("div", { class: "resp" }, el("b", { text: resp.response === "dispute" ? "Disputed" : "Acknowledged" }),
        ` by ${resp.respondent_name || "the resident"}${resp.identity_status === "verified_imessage" ? " (verified)" : ""}${resp.note ? ": “" + resp.note + "”" : ""}`) : null,
      el("div", { class: "cost" }, c.chargeable ? el("b", { class: "num", text: range(c.low, c.high) }) : el("b", { text: "$0", style: { color: "var(--muted)" } }),
        el("span", { class: "muted small", text: c.basis || "" }), el("span", { class: "grow" }),
        el("span", { class: "small muted", text: Math.round((f.confidence || 0) * 100) + "% sure" }))),
    el("div", { class: "actions" },
      reviewBtn("Confirm", "confirmed", "check"), reviewBtn("Dismiss", "dismissed", "x"),
      el("button", { class: "btn btn-ghost btn-sm", onclick: editCost }, "Edit cost")));
  function reviewBtn(text, state, ic) {
    const b = el("button", { class: "btn btn-sm " + (f.review === state ? "btn-primary" : "btn-secondary") }, icon(ic, 14), text);
    b.onclick = async () => {
      try { await api(`/api/estates/inspections/${insp.id}/findings/${f.id}`, { method: "PATCH", body: { review: f.review === state ? "pending" : state } }); await refresh(); }
      catch (e) { toast(e.message, "err"); }
    };
    return b;
  }
  async function editCost() {
    const v = prompt("Repair cost (e.g. 150 or 120-300). Use 0 to make it not chargeable.", c.chargeable ? `${c.low}-${c.high}` : "0");
    if (v == null) return;
    const m = v.replace(/[$,\s]/g, "").match(/^(\d+)(?:-(\d+))?$/);
    if (!m) { toast("Enter a number like 150 or 120-300", "err"); return; }
    try { await api(`/api/estates/inspections/${insp.id}/findings/${f.id}`, { method: "PATCH", body: { cost_low: +m[1], cost_high: +(m[2] || m[1]) } }); await refresh(); toast("Cost updated"); }
    catch (e) { toast(e.message, "err"); }
  }
  return card;
}
