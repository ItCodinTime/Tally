// Residents: every current occupancy with its move-in / move-out walkthrough state.
// Filter by community, building, term and state; select rows to text walkthrough links in bulk.
import { $, el, icon, rc } from "../core/dom.js";
import { ago, cap, initials } from "../core/format.js";
import { api } from "../core/api.js";
import { busy, toast } from "../core/toast.js";
import { DEMO, S, every, rerender } from "../core/state.js";
import { callFailure, watchCall } from "../core/calls.js";
import { WALK, actions, crumbs, emptyState, loadProps, pageIntro } from "../ui/common.js";
import { bulkbar, checkbox, clearFilters, facetSelect, query, searchBox, selection, setQuery } from "../ui/list.js";
import { openRosterImport } from "./roster-import.js";

const STATE_LABELS = Object.fromEntries(Object.entries(WALK).map(([k, [label]]) => [k, label]));
const FILTER_KEYS = ["community", "building", "term", "move_in", "move_out", "q"];

export async function viewResidents() {
  crumbs(["Residents"]);
  const q = query();
  const params = new URLSearchParams();
  for (const k of ["community", "building", "term", "move_in", "move_out"]) if (q.get(k)) params.set(k, q.get(k));
  const addBtn = el("button", { class: "btn btn-primary", type: "button", "aria-expanded": "false" }, icon("plus"), el("span", { class: "lbl", text: "Add resident" }));
  const importBtn = el("button", { class: "btn btn-secondary", type: "button", onclick: () => openRosterImport() }, icon("table"), el("span", { class: "lbl", text: "Import roster" }));
  actions(importBtn, addBtn);

  let data;
  try { data = await api("/api/estates/residents" + (params.toString() ? "?" + params : "")); }
  catch (e) { rc($("view"), pageIntro("Residents"), emptyState("alert", "Couldn't load residents", e.message)); return; }
  let rows = data.residents || [];
  const facets = data.facets || {};
  const note = el("p", { class: "notice", "aria-live": "polite" });
  const fail = (text) => { note.textContent = text; note.className = "notice call-error"; note.setAttribute("role", "alert"); };
  const clear = () => { note.textContent = ""; note.className = "notice"; };

  // ---- add resident form ----
  const formPanel = addResidentForm(fail, clear);
  formPanel.hidden = q.get("add") !== "1";
  addBtn.setAttribute("aria-expanded", String(!formPanel.hidden));
  addBtn.onclick = () => { formPanel.hidden = !formPanel.hidden; addBtn.setAttribute("aria-expanded", String(!formPanel.hidden)); if (!formPanel.hidden) formPanel.querySelector("input").focus(); };
  if (q.get("import") === "1") setTimeout(() => openRosterImport(), 0);

  // ---- filters ----
  const stateOpts = Object.keys(STATE_LABELS);
  const search = searchBox("Search name, unit or phone", (s) => { term = s; drawRows(); });
  let term = (q.get("q") || "").toLowerCase();
  const filters = el("div", { class: "filters" }, search,
    facetSelect("community", "All communities", facets.communities || []),
    facetSelect("building", "All buildings", facets.buildings || []),
    facetSelect("term", "All terms", facets.terms || []),
    el("span", { class: "sep" }),
    facetSelect("move_in", "Move-in: any", stateOpts, Object.fromEntries(stateOpts.map((s) => [s, "Move-in: " + STATE_LABELS[s]]))),
    facetSelect("move_out", "Move-out: any", stateOpts, Object.fromEntries(stateOpts.map((s) => [s, "Move-out: " + STATE_LABELS[s]]))),
    clearFilters(FILTER_KEYS));

  // ---- table ----
  const sel = selection(() => { drawRows(); drawBulk(); });
  const open = new Set();
  const tbody = el("tbody");
  const allBox = checkbox(false, (on) => sel.setAll(visible().map(key), on), "Select all residents");
  const key = (t) => (t.occupancy || {}).id || t.id;
  const visible = () => rows.filter((t) => !term || [t.resident.name, t.resident.phone, t.unit, (t.occupancy || {}).bed_label].join(" ").toLowerCase().includes(term));
  const count = el("span", { class: "count-meta" });

  const stateCell = (t, mode) => {
    const st = t[mode + "_state"] || "not_started", c = t[mode];
    const [label, tone] = WALK[st] || [cap(st), ""];
    return el("div", { class: "walk" }, el("div", { class: "row" }, el("span", { class: "tag " + tone, text: label }), c && c.at ? el("span", { class: "small muted", text: ago(c.at) }) : null),
      c && c.error ? el("div", { class: "s", title: callFailure(c.error), text: callFailure(c.error) }) : null);
  };

  function drawRows() {
    const list = visible();
    count.textContent = list.length === rows.length ? String(rows.length) : `${list.length} of ${rows.length}`;
    allBox.checked = list.length > 0 && list.every((t) => sel.has(key(t)));
    allBox.indeterminate = !allBox.checked && list.some((t) => sel.has(key(t)));
    rc(tbody, list.length ? list.flatMap((t) => {
      const id = key(t), o = t.occupancy || {};
      const expand = el("button", { class: "btn btn-ghost btn-sm", type: "button", "aria-expanded": String(open.has(id)), onclick: () => { open.has(id) ? open.delete(id) : open.add(id); drawRows(); } }, open.has(id) ? "Hide" : "Walkthroughs", icon("chev", 14));
      const tr = el("tr", { class: sel.has(id) ? "selected" : "" },
        el("td", { class: "sel", "data-label": "" }, checkbox(sel.has(id), (on) => sel.toggle(id, on), "Select " + (t.resident.name || "resident"))),
        el("td", { "data-label": "" }, el("div", { class: "row", style: { gap: "10px", flexWrap: "nowrap" } }, el("span", { class: "avatar t", text: initials(t.resident.name || "Resident") }),
          el("div", { style: { minWidth: 0 } }, el("div", { class: "nm", text: t.resident.name || "Unnamed resident" }), el("div", { class: "sub", text: t.resident.phone || "No phone number" })))),
        el("td", { "data-label": "Unit" }, el("a", { class: "nm", href: `#/p/${t.id}/residents`, text: t.unit || "Unit not assigned" }), el("div", { class: "sub", text: [o.bed_label, o.academic_term].filter(Boolean).join(" · ") })),
        el("td", { class: "half", "data-label": "Move-in" }, stateCell(t, "move_in")),
        el("td", { class: "half", "data-label": "Move-out" }, stateCell(t, "move_out")),
        el("td", { "data-label": "" }, el("div", { class: "acts" }, expand)));
      return open.has(id) ? [tr, el("tr", { class: "res-detail" }, el("td", { colspan: "6" }, residentDetail(t, fail, clear, reload)))] : [tr];
    }) : el("tr", null, el("td", { colspan: "6" }, el("div", { class: "none", text: FILTER_KEYS.some((k) => q.get(k)) || term ? "No residents match these filters." : "No residents yet." }))));
  }

  function drawBulk() {
    const ids = [...sel.ids];
    const mode = el("select", { class: "input", "aria-label": "Walkthrough type" }, el("option", { value: "move_in", text: "Move-in" }), el("option", { value: "move_out", text: "Move-out" }));
    mode.value = q.get("move_out") && !q.get("move_in") ? "move_out" : "move_in";
    const send = el("button", { class: "btn btn-secondary btn-sm", type: "button" }, icon("send", 14), "Text walkthrough link");
    send.onclick = async () => {
      if (!confirm(`Text a private ${mode.value === "move_in" ? "move-in" : "move-out"} walkthrough link to ${ids.length} resident${ids.length === 1 ? "" : "s"}? Each link works once, for 30 minutes.`)) return;
      busy(send, true, "Sending…");
      try {
        const r = await api("/api/estates/walkthrough-links/bulk", { method: "POST", body: { occupancy_ids: ids, inspect_mode: mode.value, send_sms: true } });
        const parts = [r.sent ? `${r.sent} sent` : "", r.skipped ? `${r.skipped} skipped (already recorded or texted recently)` : "", r.failed ? `${r.failed} failed` : ""].filter(Boolean);
        toast(parts.join(" · ") || "Nothing to send", r.failed ? "err" : "ok");
        const firstFail = (r.results || []).find((x) => x.status === "failed");
        if (firstFail) fail(firstFail.error || "Some links could not be texted");
        sel.clear();
      } catch (e) { toast(e.message, "err"); busy(send, false); }
    };
    bulkbar(ids.length, mode, send, el("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => sel.clear() }, "Clear"));
  }

  async function reload() {
    try { rows = (await api("/api/estates/residents" + (params.toString() ? "?" + params : ""))).residents || []; } catch { return; }
    drawRows();
  }

  const table = rows.length || FILTER_KEYS.some((k) => q.get(k))
    ? el("div", { class: "card table-wrap" }, el("table", { class: "tbl res-tbl" },
      el("thead", null, el("tr", null, el("th", { class: "sel" }, allBox), ["Resident", "Unit / bed", "Move-in", "Move-out", ""].map((h) => el("th", { text: h })))), tbody))
    : emptyState("users", "No residents yet", "Import your roster from a spreadsheet, or add residents one by one.",
      el("button", { class: "btn btn-primary", type: "button", onclick: () => openRosterImport() }, icon("table"), "Import roster"),
      el("button", { class: "btn btn-secondary", type: "button", onclick: () => addBtn.click() }, icon("plus"), "Add resident"));

  rc($("view"),
    pageIntro("Residents", count, el("p", { class: "lede", text: "Every current resident and where their move-in and move-out walkthroughs stand. Select residents to text walkthrough links in bulk." })),
    formPanel, note, filters, table);
  drawRows();
  drawBulk();
  const live = () => rows.some((t) => [t.move_in, t.move_out].some((c) => c && c.result === "in_progress"));
  let n = 0;
  every(4000, () => { n += 1; if (live() || n % 8 === 0) reload(); });
}

function addResidentForm(fail, clear) {
  const name = el("input", { class: "input", placeholder: "Joey Tribbiani", autocomplete: "off", required: "" });
  const phone = el("input", { class: "input", placeholder: "+1 555 123 4567", autocomplete: "off", inputmode: "tel", required: "" });
  const mobilePlatform = el("select", { class: "input" },
    el("option", { value: "auto", text: "Auto · works on any phone" }),
    el("option", { value: "apple", text: "iPhone · FaceTime" }),
    el("option", { value: "android", text: "Android · secure text link" }));
  const unit = el("input", { class: "input", placeholder: "The Nine · 4B", autocomplete: "off", required: "", list: "residentUnits" });
  const bed = el("input", { class: "input", placeholder: "Bed B", autocomplete: "off" });
  const term = el("input", { class: "input", placeholder: "2026–27", autocomplete: "off" });
  const unitChoices = el("datalist", { id: "residentUnits" }, S.props.map((p) => el("option", { value: p.name })));
  const add = el("button", { class: "btn btn-primary", type: "submit" }, "Add resident");
  const form = el("form", { class: "tenant-add" },
    el("label", { class: "field" }, el("span", { text: "Resident name" }), name),
    el("label", { class: "field" }, el("span", { text: "Mobile number or Apple ID" }), phone),
    el("label", { class: "field" }, el("span", { text: "Phone type" }), mobilePlatform),
    el("label", { class: "field" }, el("span", { text: "Existing or new unit" }), unit, unitChoices),
    el("label", { class: "field" }, el("span", { text: "Bed / space" }), bed),
    el("label", { class: "field" }, el("span", { text: "Academic term" }), term), add);
  const panel = el("section", { class: "card card-pad resident-add-panel" },
    el("div", { class: "resident-add-head" }, el("h2", { text: "Add resident" }),
      el("button", { class: "btn btn-ghost btn-icon", type: "button", "aria-label": "Close resident form", onclick: () => { panel.hidden = true; setQuery({ add: "" }); } }, icon("x"))),
    form);
  form.onsubmit = async (event) => {
    event.preventDefault(); busy(add, true, "Adding…"); clear();
    try {
      const existing = S.props.find((p) => p.name.trim().toLowerCase() === unit.value.trim().toLowerCase());
      const occupancy = { status: "active", bed_label: bed.value.trim(), academic_term: term.value.trim() };
      if (existing) {
        await api(`/api/estates/properties/${existing.id}/residents`, { method: "POST", body: { name: name.value.trim(), phone: phone.value.trim(), mobile_platform: mobilePlatform.value, occupancy } });
      } else {
        await api("/api/estates/properties", { method: "POST", body: { name: unit.value.trim(), kind: "student_housing", tenant: { name: name.value.trim(), phone: phone.value.trim(), mobile_platform: mobilePlatform.value }, occupancy } });
      }
      toast("Resident added"); await loadProps(); setQuery({ add: "" }); rerender();
    } catch (e) { fail(e.message); }
    finally { busy(add, false); }
  };
  return panel;
}

// Expanded row: the resident's phone type plus move-in and move-out walkthrough controls.
function residentDetail(t, fail, clear, reload) {
  const verdict = (c, mode) => {
    if (!c) return ["Not started", ""];
    const n = (c.findings || []).length;
    if (c.result === "in_progress") return [c.current ? `In progress · ${c.current}` : "Calling…", "amber"];
    if (c.result === "no_answer") return [/refused|verified|busy/i.test(c.error) ? "Call refused" : "No answer", "red"];
    if (c.result === "needs_review") return [`${n} issue${n === 1 ? "" : "s"} to review`, "red"];
    if (c.result === "incomplete") return ["Incomplete", "amber"];
    if (c.result === "passed") return [mode === "move_out" ? "Passed" : "Recorded, no issues", "green"];
    return ["Unknown", ""];
  };
  const checkBox = (mode, title, action) => {
    const c = t[mode];
    const [label, tone] = verdict(c, mode);
    const residentPlatform = t.resident.mobile_platform || (String(t.resident.phone || "").includes("@") ? "apple" : "auto");
    const callFaceTime = async (button) => {
      busy(button, true, "Calling…"); clear();
      try {
        const d = await api(`/api/estates/properties/${t.id}/facetime`, { method: "POST", body: { role: "tenant", video: true, inspect_mode: mode, occupancy_id: (t.occupancy || {}).id || "" } });
        toast(`Tally is calling ${t.resident.name || "the resident"} on FaceTime.`);
        watchCall((d.call || {}).meeting_id, async (msg) => { fail(msg); await reload(); });
        await reload();
      } catch (e) { fail(callFailure(e.message) || e.message); toast(e.message, "err"); busy(button, false); }
    };
    const createBrowserInvite = async (button, sendSms) => {
      busy(button, true, sendSms ? "Texting…" : "Creating…"); clear();
      try {
        const d = await api(`/api/estates/properties/${t.id}/walkthrough-link`, { method: "POST", body: { inspect_mode: mode, occupancy_id: (t.occupancy || {}).id || "", send_sms: sendSms } });
        const link = (d.walkthrough || {}).url || "";
        if (!link) throw new Error("The walkthrough link was not returned");
        if (sendSms && (d.delivery || {}).status !== "failed") {
          toast(`Secure walkthrough link texted to ${t.resident.name || "the resident"}.`);
        } else {
          try { await navigator.clipboard.writeText(link); }
          catch { prompt("Copy this private walkthrough link:", link); }
          if (sendSms) {
            const message = (d.delivery || {}).error || "The text could not be delivered";
            fail(`${message}. The link was copied so you can send it manually.`);
            toast("Text failed; private link copied instead.", "err");
          } else toast("Private browser link copied. It works once for 30 minutes.");
        }
      } catch (e) { fail(e.message); toast(e.message, "err"); }
      finally { busy(button, false); }
    };
    const automaticIsFaceTime = (t.mobile_delivery || {}).channel ? t.mobile_delivery.channel === "facetime" : residentPlatform === "apple";
    const btn = el("button", { class: "btn btn-sm " + (!c ? "btn-primary" : "btn-secondary"), type: "button" },
      icon(automaticIsFaceTime ? "video" : "phone", 14), c ? `${action} again` : (automaticIsFaceTime ? action : "Text walkthrough link"));
    btn.disabled = !!(c && c.result === "in_progress") || DEMO;
    btn.onclick = () => automaticIsFaceTime ? callFaceTime(btn) : createBrowserInvite(btn, true);
    const fallbackBtn = automaticIsFaceTime
      ? el("button", { class: "btn btn-ghost btn-sm", type: "button", title: "Text a private link that works on iPhone or Android" }, icon("phone", 14), "Text link")
      : el("button", { class: "btn btn-ghost btn-sm", type: "button", title: "Override automatic delivery and try FaceTime" }, icon("video", 14), "Try FaceTime");
    fallbackBtn.onclick = () => automaticIsFaceTime ? createBrowserInvite(fallbackBtn, true) : callFaceTime(fallbackBtn);
    const browserBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", title: "Copy a private one-time link for any mobile browser" }, icon("link", 14), "Copy link");
    browserBtn.onclick = () => createBrowserInvite(browserBtn, false);
    return el("div", { class: "tenant-check" }, el("h3", { text: title }),
      el("div", { class: "row", style: { gap: "8px" } }, el("span", { class: "tag " + tone, text: label }), c ? el("span", { class: "small muted", text: ago(c.at) }) : null),
      c && c.error ? el("div", { class: "call-error", role: "alert", text: callFailure(c.error) }) : null,
      c && ((c.findings || []).length || (c.not_shown || []).length) ? el("ul", { class: "tenant-detail" },
        (c.findings || []).map((f) => el("li", null, el("b", { text: cap(f.severity || "low") + ": " }), `${f.issue}${f.surface ? " (" + f.surface + ")" : ""}`)),
        (c.not_shown || []).map((a) => el("li", { text: "Not shown: " + a }))) : null,
      el("div", { class: "row", style: { marginTop: "10px", gap: "8px" } }, btn, fallbackBtn, browserBtn,
        c && c.report_url ? el("a", { class: "btn btn-ghost btn-sm", href: c.report_url, target: "_blank", rel: "noopener" }, icon("doc", 14), "View report") : null));
  };
  const platformPicker = el("select", { class: "input platform-pick", title: "How Tally should reach this resident", "aria-label": `Phone type for ${t.resident.name || "resident"}` },
    el("option", { value: "auto", text: "Auto · secure text" }),
    el("option", { value: "apple", text: "iPhone · FaceTime" }),
    el("option", { value: "android", text: "Android · secure text" }));
  platformPicker.value = t.resident.mobile_platform || (String(t.resident.phone || "").includes("@") ? "apple" : "auto");
  platformPicker.disabled = !t.resident.id;
  platformPicker.onchange = async () => {
    const previous = t.resident.mobile_platform || "auto";
    platformPicker.disabled = true;
    try {
      await api(`/api/estates/residents/${t.resident.id}`, { method: "PATCH", body: { mobile_platform: platformPicker.value } });
      t.resident.mobile_platform = platformPicker.value;
      toast("Resident phone type updated");
      await reload();
    } catch (e) { platformPicker.value = previous; toast(e.message, "err"); }
    finally { platformPicker.disabled = false; }
  };
  return el("div", null,
    el("div", { class: "row", style: { marginBottom: "12px" } }, el("span", { class: "small muted", text: "Reach this resident by" }), platformPicker),
    el("div", { class: "tenant-checks" },
      checkBox("move_in", "Move-in walkthrough", "Start move-in check"),
      checkBox("move_out", "Move-out walkthrough", "Start move-out check")));
}
