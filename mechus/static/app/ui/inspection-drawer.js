// Drawer for creating an inspection from uploaded footage and watching it process.
import { $, el, icon, rc } from "../core/dom.js";
import { KIND } from "../core/format.js";
import { api, uploadFile } from "../core/api.js";
import { busy, toast } from "../core/toast.js";
import { DEMO, rerender } from "../core/state.js";

const isPhone = () => matchMedia("(max-width: 760px)").matches;

export async function openInspection(p, insps, kind, iid) {
  const dlg = $("dlgInspect");
  let insp = iid ? (await api(`/api/estates/inspections/${iid}`)).inspection : null;
  let chosen = kind || (insps.some((i) => i.kind === "move_in" && i.status === "ready") ? "move_out" : "move_in");
  const activeOccupancies = (p.occupancies || []).filter((o) => ["active", "notice"].includes(o.status));
  const residentById = Object.fromEntries((p.residents || []).map((r) => [r.id, r]));
  let chosenOccupancy = (insp && insp.occupancy_id) || (activeOccupancies.length === 1 ? activeOccupancies[0].id : "");
  const queue = [];
  let poll = null;
  const close = () => { clearInterval(poll); dlg.close(); rerender(); };
  $("inspClose").onclick = close;
  dlg.onclose = () => clearInterval(poll);

  function render() {
    const body = $("inspBody"), foot = $("inspFoot");
    $("inspTitle").textContent = insp ? `${KIND[insp.kind]} inspection` : "New inspection";
    $("inspSub").textContent = p.name;
    if (insp && ["processing", "ready", "failed"].includes(insp.status)) return renderProgress(body, foot);
    const media = insp ? insp.media : [];
    const occupancyPicker = !insp && ["move_in", "move_out"].includes(chosen) && activeOccupancies.length ? el("label", { class: "field" },
      el("span", { text: "Resident" }),
      el("select", { class: "input", onchange: (e) => { chosenOccupancy = e.target.value; render(); } },
        activeOccupancies.length > 1 ? el("option", { value: "", text: "Choose a resident…", selected: !chosenOccupancy }) : null,
        activeOccupancies.map((o) => { const r = residentById[o.resident_id] || {}; return el("option", { value: o.id, selected: chosenOccupancy === o.id, text: [r.name || "Resident", o.bed_label, o.academic_term].filter(Boolean).join(" · ") }); }))) : null;
    rc(body,
      insp ? null : el("div", null, el("div", { class: "form-section", text: "Type", style: { marginBottom: "8px" } }), el("div", { class: "kind-pick" },
        [["move_in", "Move-in", "Baseline for this resident"], ["move_out", "Move-out", "Compared against the same resident's move-in"], ["routine", "Routine", "Periodic condition check"], ["survey", "Survey", "Common area or site"]]
          .map(([k, label, sub]) => el("button", { type: "button", "aria-pressed": String(chosen === k), onclick: () => { chosen = k; render(); } }, el("b", { text: label }), el("span", { text: sub }))))),
      occupancyPicker,
      chosen === "move_out" && !insp ? el("div", { class: "pair-hint", style: { margin: 0 } }, icon("link"),
        el("span", { text: insps.some((i) => i.kind === "move_in" && i.status === "ready" && (!chosenOccupancy || i.occupancy_id === chosenOccupancy)) ? "Will compare against this resident's latest move-in report." : "No finished move-in report for this resident yet, so this becomes a condition inventory." })) : null,
      el("div", null, el("div", { class: "form-section", text: "Footage", style: { marginBottom: "8px" } }),
        dropZone(),
        isPhone() ? el("button", { class: "btn btn-secondary", type: "button", style: { width: "100%", marginTop: "8px" }, onclick: () => pick($("cameraInput")) }, icon("video"), "Record video now") : null,
        el("div", { class: "files" }, media.map((m) => fileRow(m.filename, m.kind, 1, m.id)), queue.map((q) => q.row))),
      el("p", { class: "small muted", text: "Tip: walk slowly, film each wall, floor and fixture, and say what you see out loud. Tally transcribes your narration and uses it as evidence." }));
    const ready = media.length + queue.filter((q) => q.done).length > 0;
    const go = el("button", { class: "btn btn-primary", disabled: !ready || queue.some((q) => !q.done && !q.error) }, icon("sparkle"), "Process footage");
    go.onclick = async () => {
      busy(go, true, "Starting…");
      try { const d = await api(`/api/estates/inspections/${insp.id}/process`, { method: "POST" }); insp.status = "processing"; if (d.ai_mode === "offline") toast("Running in offline AI mode (no OpenAI key)", "info"); startPolling(); render(); }
      catch (e) { toast(e.message, "err"); busy(go, false); }
    };
    rc(foot, el("button", { class: "btn btn-secondary", onclick: close }, insp ? "Save draft" : "Cancel"), go);
  }
  function pick(input) { input.onchange = (e) => addFiles([...e.target.files]); input.value = ""; input.click(); }
  function dropZone() {
    const z = el("div", { class: "drop", tabindex: "0", role: "button" }, icon("upload", 28), el("div", null, el("b", { text: isPhone() ? "Choose videos or photos" : "Drop videos, photos or voice memos" })), el("div", { class: "small", text: "or click to choose · MP4, MOV, HEIC, JPG, M4A" }));
    z.onclick = () => pick($("fileInput"));
    z.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && z.click();
    z.ondragover = (e) => { e.preventDefault(); z.classList.add("over"); };
    z.ondragleave = () => z.classList.remove("over");
    z.ondrop = (e) => { e.preventDefault(); z.classList.remove("over"); addFiles([...e.dataTransfer.files]); };
    return z;
  }
  function fileRow(name, kind, progress, mid) {
    const bar = el("i", { style: { width: Math.round(progress * 100) + "%" } });
    const ic = kind === "video" ? "video" : kind === "audio" ? "mic" : "image";
    const row = el("div", { class: "file" }, icon(ic, 16), el("span", { class: "nm", text: name }), el("div", { class: "bar" }, bar),
      mid ? el("button", { class: "btn btn-ghost btn-icon btn-sm", "aria-label": "Remove " + name, onclick: async () => { try { await api(`/api/estates/inspections/${insp.id}/media/${mid}`, { method: "DELETE" }); insp.media = insp.media.filter((m) => m.id !== mid); render(); } catch (e) { toast(e.message, "err"); } } }, icon("x", 14)) : null);
    row._bar = bar;
    return row;
  }
  async function addFiles(files) {
    if (!files.length) return;
    if (!insp) {
      if (["move_in", "move_out"].includes(chosen) && activeOccupancies.length > 1 && !chosenOccupancy) { toast("Choose the resident for this inspection.", "err"); return; }
      try { insp = (await api(`/api/estates/properties/${p.id}/inspections`, { method: "POST", body: { kind: chosen, occupancy_id: chosenOccupancy } })).inspection; }
      catch (e) { toast(e.message, "err"); return; }
      insp.media = insp.media || [];
    }
    const items = files.map((f) => { const q = { file: f, done: false, error: "", row: fileRow(f.name, /video/.test(f.type) || /\.(mov|mp4|m4v)$/i.test(f.name) ? "video" : /audio/.test(f.type) ? "audio" : "image", 0) }; queue.push(q); return q; });
    render();
    for (const q of items) {
      try { await uploadFile(insp.id, q.file, (pr) => { q.row._bar.style.width = Math.round(pr * 100) + "%"; }); q.done = true; }
      catch (e) { q.error = e.message; q.row.style.color = "var(--red)"; toast(`${q.file.name}: ${e.message}`, "err"); }
    }
    if (!DEMO) insp = (await api(`/api/estates/inspections/${insp.id}`)).inspection;
    else insp.media = (insp.media || []).concat(items.filter((q) => q.done).map((q) => ({ id: "m" + Math.random(), filename: q.file.name, kind: "video" })));
    queue.length = 0;
    render();
  }
  function renderProgress(body, foot) {
    const stepIcon = (st) => st === "done" ? icon("check", 12) : st === "failed" ? icon("x", 12) : st === "skipped" ? el("span", { text: "–", style: { fontSize: "12px" } }) : null;
    rc(body,
      el("div", { class: "bar", style: { marginTop: 0, height: "6px" } }, el("i", { style: { width: Math.round((insp.progress || 0) * 100) + "%" } })),
      el("div", { class: "stepper", style: { marginTop: "10px" } }, (insp.stages || []).map((s) => el("div", { class: "step " + s.state }, el("span", { class: "ic" }, stepIcon(s.state)),
        el("div", null, el("div", { class: "l", text: s.label }), s.detail ? el("div", { class: "d", text: s.detail }) : null)))),
      insp.status === "failed" ? el("div", { class: "call-error", text: insp.error }) : null,
      insp.status === "processing" ? el("p", { class: "small muted", text: "You can close this; processing continues in the background." }) : null);
    const btns = [el("button", { class: "btn btn-secondary", onclick: close }, "Close")];
    if (insp.status === "ready") btns.push(el("button", { class: "btn btn-primary", onclick: () => { clearInterval(poll); dlg.close(); location.hash = `#/p/${p.id}/report/${insp.id}`; } }, "Open report"));
    if (insp.status === "failed") btns.push(el("button", { class: "btn btn-primary", onclick: async () => { try { await api(`/api/estates/inspections/${insp.id}/process`, { method: "POST" }); insp.status = "processing"; startPolling(); render(); } catch (e) { toast(e.message, "err"); } } }, "Retry"));
    rc(foot, ...btns);
  }
  function startPolling() {
    clearInterval(poll);
    poll = setInterval(async () => {
      try { insp = (await api(`/api/estates/inspections/${insp.id}`)).inspection; } catch { return; }
      render();
      if (insp.status !== "processing") { clearInterval(poll); if (insp.status === "ready") toast("Report ready"); }
    }, 1200);
  }
  if (insp && insp.status === "processing") startPolling();
  render();
  if (!dlg.open) dlg.showModal();
}
