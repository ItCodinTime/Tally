// Evidence record (draft → finalized), the finalize dialog and the voiced audio summary for one report.
import { $, el, icon, rc } from "../core/dom.js";
import { LANGS } from "../core/format.js";
import { api, assetUrl, chertGuard, downloadProtected } from "../core/api.js";
import { busy, toast } from "../core/toast.js";
import { DEMO, S, apiUrl, rerender } from "../core/state.js";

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

// Open the finalize dialog; reloads the page view when a new version is frozen.
export async function finalizeRecord(p, iid, rec) {
  if (DEMO) { toast("Finalizing is off in the demo", "err"); return; }
  const result = await finalizeDialog(p, iid, (rec.version || 0) + 1);
  if (!result) return;
  toast(`Evidence record v${result.artifact.version} finalized`);
  rerender();
}

export function evidencePanel(p, insp, iid, rec, t) {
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
    class: "btn btn-primary", disabled: pending > 0 || DEMO || null, title: pending ? "Review every finding first" : "",
    onclick: () => finalizeRecord(p, iid, rec) }, icon("check"), state === "newer_draft" ? `Finalize v${nextVersion}` : "Finalize record");
  return el("div", { class: "card evidence-card" },
    el("div", { class: "ev-main" },
      el("div", { class: "row" }, el("strong", { text: titles[state] || titles.draft }),
        el("span", { class: "tag " + (state === "finalized" ? "green" : state === "newer_draft" ? "red" : "amber"), text: state === "finalized" ? "Final" : state === "newer_draft" ? "Changed" : "Draft" })),
      meta.length ? el("div", { class: "ev-meta", text: meta.join(" · ") }) : null,
      rec.manifest_sha256 ? el("div", { class: "ev-hash", text: `SHA-256 ${rec.manifest_sha256}` }) : null),
    el("div", { class: "ev-actions" }, pdfBtn, packageBtn, finalizeBtn));
}

export function audioBlock(p, insp) {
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
