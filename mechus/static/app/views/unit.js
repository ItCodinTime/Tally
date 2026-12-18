// One unit: residents (beds), inspections, report, iMessage, timeline and details.
import { $, el, icon, put, rc } from "../core/dom.js";
import { KIND, MSGKIND, ago, cap, initials, range, toDate } from "../core/format.js";
import { api, chertGuard } from "../core/api.js";
import { busy, copyText, toast } from "../core/toast.js";
import { S, every, rerender } from "../core/state.js";
import { callFailure, watchCall } from "../core/calls.js";
import { actions, crumbs, emptyState, loadProps, statusTag, unitLine } from "../ui/common.js";
import { openUnitDialog } from "../ui/unit-dialog.js";
import { openInspection } from "../ui/inspection-drawer.js";
import { renderReport } from "./report.js";

export async function viewUnit(r) {
  const d = await api(`/api/estates/properties/${r.pid}`);
  // The detail endpoint returns residents and occupancies beside the property.
  const p = { ...d.property, residents: d.residents || d.property.residents || [], occupancies: d.occupancies || d.property.occupancies || [] };
  const insps = d.inspections || [];
  crumbs(["Units", "#/units"], [p.name]);
  actions(
    el("button", { class: "btn btn-secondary", onclick: () => openUnitDialog(p) }, el("span", { class: "lbl", text: "Edit" }), icon("gear", 15)),
    el("button", { class: "btn btn-primary", onclick: () => openInspection(p, insps) }, icon("upload"), el("span", { class: "lbl", text: "New inspection" })));
  const ready = insps.filter((i) => i.status === "ready");
  const active = p.occupancies.filter((o) => ["active", "notice"].includes(o.status));
  const tabs = [["residents", "Residents", active.length], ["inspections", "Inspections", insps.length], ["report", "Report", ready.length], ["messages", "iMessage", ""], ["timeline", "Timeline", ""], ["details", "Details", ""]];
  const tab = tabs.some(([k]) => k === r.tab) ? r.tab : "residents";
  const iid = r.iid || (ready[0] || {}).id || "";
  const head = el("div", null,
    el("div", { class: "p-head" }, el("div", { class: "grow" },
      p.community ? el("div", { class: "eyebrow", text: [p.community, p.building].filter(Boolean).join(" · ") }) : null,
      el("h1", { text: p.name }),
      el("div", { class: "muted", style: { marginTop: "4px" }, text: [p.address, p.unit && "Unit " + p.unit].filter(Boolean).join(" · ") }),
      el("div", { class: "people" }, p.sample ? el("span", { class: "tag amber", text: "Sample unit · nothing is sent" }) : null,
        el("span", { class: "tag" }, icon("bed", 13), `${active.length} current resident${active.length === 1 ? "" : "s"}`),
        (p.landlord || {}).name ? el("span", null, "Manager ", el("b", { text: p.landlord.name })) : null,
        p.chat_id ? el("span", { class: "tag green" }, el("span", { class: "d" }), "iMessage group live") : null))),
    el("div", { class: "tabs", role: "tablist" }, tabs.map(([k, label, n]) => el("a", { class: "tab", role: "tab", "aria-selected": String(tab === k), href: `#/p/${p.id}/${k}${k === "report" && iid ? "/" + iid : ""}` }, label, n ? el("span", { class: "n", text: n }) : null))));
  const body = el("div");
  rc($("view"), head, body);
  if (tab === "residents") renderResidents(body, p, insps);
  else if (tab === "inspections") renderInspections(body, p, insps);
  else if (tab === "report") await renderReport(body, p, insps, iid);
  else if (tab === "messages") await renderMessages(body, p, insps);
  else if (tab === "timeline") await renderTimeline(body, p);
  else if (tab === "details") renderDetails(body, p);
}

// ---------- residents (beds) ----------
function renderResidents(body, p, insps) {
  const byId = Object.fromEntries(p.residents.map((x) => [x.id, x]));
  const rows = p.occupancies.slice().sort((a, b) => (["active", "notice"].includes(b.status) - ["active", "notice"].includes(a.status)) || String(a.bed_label).localeCompare(String(b.bed_label)));
  const inspFor = (oid, kind) => insps.find((i) => i.occupancy_id === oid && i.kind === kind);
  const note = el("p", { class: "notice", "aria-live": "polite" });

  const callBtn = (o, res, mode) => {
    const b = el("button", { class: "btn btn-secondary btn-sm", type: "button" }, icon("video", 14), mode === "move_out" ? "Move-out call" : "Move-in call");
    b.onclick = async () => {
      if (!res.phone) { toast("Add the resident's phone number first.", "err"); return; }
      busy(b, true, "Calling…"); note.textContent = ""; note.className = "notice";
      try {
        const d = await api(`/api/estates/properties/${p.id}/facetime`, { method: "POST", body: { role: "tenant", video: true, inspect_mode: mode, occupancy_id: o.id } });
        toast(`Tally is calling ${res.name || "the resident"} on FaceTime`);
        watchCall((d.call || {}).meeting_id, (msg) => { note.textContent = msg; note.className = "notice call-error"; });
      } catch (e) { note.textContent = callFailure(e.message) || e.message; note.className = "notice call-error"; }
      finally { busy(b, false); }
    };
    return b;
  };
  const editBtn = (o, res) => {
    const b = el("button", { class: "btn btn-ghost btn-sm", type: "button" }, "Edit");
    b.onclick = async () => {
      const name = prompt("Resident name", res.name || ""); if (name == null) return;
      const phone = prompt("Mobile number or Apple ID", res.phone || ""); if (phone == null) return;
      const bed = prompt("Bed / space", o.bed_label || ""); if (bed == null) return;
      try {
        await api(`/api/estates/residents/${res.id}`, { method: "PATCH", body: { name: name.trim(), phone: phone.trim() } });
        await api(`/api/estates/occupancies/${o.id}`, { method: "PATCH", body: { bed_label: bed.trim() } });
        toast("Resident updated"); rerender();
      } catch (e) { toast(e.message, "err"); }
    };
    return b;
  };
  const endBtn = (o, res) => ["active", "notice"].includes(o.status) ? el("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: async () => {
    if (!confirm(`End ${res.name || "this resident"}'s occupancy? Their reports stay on record.`)) return;
    try { await api(`/api/estates/occupancies/${o.id}`, { method: "PATCH", body: { status: "ended", end_date: new Date().toISOString().slice(0, 10) } }); toast("Occupancy ended"); rerender(); }
    catch (e) { toast(e.message, "err"); }
  } }, "End") : null;
  const recordTag = (i, label) => i ? el("a", { class: "tag " + (i.status === "ready" ? ((i.totals || {}).pending_review ? "amber" : "green") : ""), href: i.status === "ready" ? `#/p/${p.id}/report/${i.id}` : `#/p/${p.id}/inspections`, text: `${label} ${i.status === "ready" ? "on record" : i.status}` }) : el("span", { class: "tag", text: `No ${label.toLowerCase()}` });

  const table = rows.length ? el("div", { class: "card table-wrap" }, el("table", { class: "tbl" },
    el("thead", null, el("tr", null, ["Resident", "Bed / term", "Records", "Status", ""].map((h) => el("th", { text: h })))),
    el("tbody", null, rows.map((o) => {
      const res = byId[o.resident_id] || {};
      const current = ["active", "notice"].includes(o.status);
      return el("tr", null,
        el("td", { "data-label": "" }, el("div", { class: "row", style: { gap: "10px", flexWrap: "nowrap" } }, el("span", { class: "avatar t", text: initials(res.name) }),
          el("div", null, el("div", { class: "nm", text: res.name || "Unnamed resident" }), el("div", { class: "sub", text: res.phone || "No phone number" })))),
        el("td", { "data-label": "Bed / term" }, el("div", { text: o.bed_label || o.space_label || "—" }), el("div", { class: "sub", text: o.academic_term || "" })),
        el("td", { "data-label": "Records" }, el("div", { class: "row", style: { gap: "6px" } }, recordTag(inspFor(o.id, "move_in"), "Move-in"), recordTag(inspFor(o.id, "move_out"), "Move-out"))),
        el("td", { "data-label": "Status" }, el("span", { class: "tag " + (current ? "green" : ""), text: cap(o.status) })),
        el("td", { "data-label": "" }, el("div", { class: "acts" }, current && !p.sample ? callBtn(o, res, inspFor(o.id, "move_in") ? "move_out" : "move_in") : null, editBtn(o, res), endBtn(o, res))));
    })))) : emptyState("users", "No residents in this unit", "Add each resident with their bed so move-in and move-out records stay matched.");

  // Add a resident to this unit.
  const f = { name: el("input", { class: "input", required: "", placeholder: "Full name" }), phone: el("input", { class: "input", inputmode: "tel", placeholder: "+15551234567 or Apple ID" }),
    platform: el("select", { class: "input" }, el("option", { value: "auto", text: "Auto · works on any phone" }), el("option", { value: "apple", text: "iPhone · FaceTime" }), el("option", { value: "android", text: "Android · secure text link" })),
    bed: el("input", { class: "input", placeholder: "Bed A" }), term: el("input", { class: "input", placeholder: "2026–27" }) };
  const add = el("button", { class: "btn btn-primary", type: "submit" }, icon("plus"), "Add resident");
  const form = el("form", { class: "card card-pad stack", style: { marginTop: "20px" } }, el("h2", { text: "Add a resident to this unit" }),
    el("div", { class: "tenant-add" }, el("label", { class: "field" }, el("span", { text: "Name" }), f.name), el("label", { class: "field" }, el("span", { text: "Mobile number or Apple ID" }), f.phone),
      el("label", { class: "field" }, el("span", { text: "Phone type" }), f.platform), el("label", { class: "field" }, el("span", { text: "Bed / space" }), f.bed),
      el("label", { class: "field" }, el("span", { text: "Academic term" }), f.term), add));
  form.onsubmit = async (e) => {
    e.preventDefault(); busy(add, true, "Adding…");
    try {
      await api(`/api/estates/properties/${p.id}/residents`, { method: "POST", body: { name: f.name.value.trim(), phone: f.phone.value.trim(), mobile_platform: f.platform.value, occupancy: { status: "active", bed_label: f.bed.value.trim(), academic_term: f.term.value.trim() } } });
      toast("Resident added"); await loadProps(); rerender();
    } catch (err) { toast(err.message, "err"); busy(add, false); }
  };
  put(body, note, table, p.sample ? null : form);
}

// ---------- inspections ----------
function renderInspections(body, p, insps) {
  if (!insps.length) {
    put(body, emptyState("video", "Start with a move-in walkthrough", "Film each room slowly and talk through anything you notice. Tally builds the baseline report.",
      el("button", { class: "btn btn-primary", onclick: () => openInspection(p, insps, "move_in") }, icon("upload"), "Upload move-in footage")));
    return;
  }
  const hasMoveIn = insps.some((i) => i.kind === "move_in" && i.status === "ready");
  const hasMoveOut = insps.some((i) => i.kind === "move_out");
  if (hasMoveIn && !hasMoveOut) put(body, el("div", { class: "pair-hint" }, icon("sparkle"), el("span", { class: "grow", text: "Move-in baseline is ready. At move-out, upload new footage and Tally compares every room automatically." }),
    el("button", { class: "btn btn-primary btn-sm", onclick: () => openInspection(p, insps, "move_out") }, "Start move-out")));
  const residentName = (oid) => { const o = p.occupancies.find((x) => x.id === oid); const r = o && p.residents.find((x) => x.id === o.resident_id); return r ? r.name : ""; };
  put(body, el("div", { class: "insp-grid" }, insps.map((i) => {
    const t = i.totals || {};
    const open = () => i.status === "ready" ? (location.hash = `#/p/${p.id}/report/${i.id}`) : openInspection(p, insps, null, i.id);
    return el("div", { class: "card insp", tabindex: "0", role: "button", onclick: open, onkeydown: (e) => e.key === "Enter" && open() },
      el("div", { class: "row" }, el("div", { class: "k grow", text: KIND[i.kind] + (i.label ? " · " + i.label : "") }), statusTag(i)),
      el("div", { class: "small muted", text: [residentName(i.occupancy_id), `Created ${ago(i.created_at)}`, `${i.media_count} file${i.media_count === 1 ? "" : "s"}`].filter(Boolean).join(" · ") }),
      i.status === "ready" ? el("div", { class: "istats" }, el("span", null, el("b", { text: i.rooms }), " rooms"), el("span", null, el("b", { text: t.findings || 0 }), t.findings === 1 ? " finding" : " findings"),
        i.kind === "move_out" ? el("span", null, el("b", { class: "num", text: range(t.chargeable_low, t.chargeable_high) }), " est.") : null) : null,
      i.status === "processing" ? el("div", { class: "bar" }, el("i", { style: { width: Math.round((i.progress || 0) * 100) + "%" } })) : null,
      i.status === "failed" ? el("div", { class: "small", style: { color: "var(--red)", marginTop: "8px" }, text: i.error }) : null);
  })));
  if (insps.some((i) => i.status === "processing")) every(2500, rerender);
}

// ---------- iMessage ----------
async function renderMessages(body, p, insps) {
  const st = S.status || {};
  const ll = p.landlord || {}, tn = p.residents[0] || p.tenant || {};
  if (!p.chat_id) {
    const btn = el("button", { class: "btn btn-primary" }, icon("users"), "Create iMessage group");
    btn.onclick = async () => {
      busy(btn, true, "Creating…");
      try { await api(`/api/estates/properties/${p.id}/group`, { method: "POST", body: {} }); toast("iMessage group created"); rerender(); }
      catch (e) { chertGuard(e) || toast(e.message, "err"); busy(btn, false); }
    };
    put(body, el("div", { class: "card imessage-setup" },
      el("span", { class: "imessage-mark" }, icon("chat", 26)),
      el("div", { class: "imessage-setup-copy" },
        el("div", { class: "eyebrow", text: "Messages app" }),
        el("h2", { text: "Start the unit's iMessage group" }),
        el("p", { class: "muted", text: `Create one real iMessage conversation for ${[ll.name || ll.phone, tn.name || tn.phone].filter(Boolean).join(" and ") || "the manager and residents"}. Tally joins it to log repairs, photos, agreements and reports.` }),
        el("p", { class: "small muted", text: "Everyone keeps chatting in the Messages app; this page only sets the group up and shows what Tally logged." }),
        !(ll.phone || tn.phone) ? el("p", { class: "small", style: { color: "var(--amber)" }, text: "Add at least one phone number first." }) : null,
        !st.connected ? el("p", { class: "small", style: { color: "var(--amber)" }, text: "Connect Chert in Settings before creating the group." }) : null,
        el("div", { class: "row imessage-setup-actions" }, btn))));
    return;
  }
  const events = (await api(`/api/estates/properties/${p.id}/timeline?limit=80`)).events || [];
  const messages = events.filter((e) => ["message", "direct", "alert", "facetime"].includes(e.kind)).slice(-12).reverse();
  const latest = insps.find((i) => i.status === "ready");
  const reportBtn = latest ? el("button", { class: "btn btn-secondary" }, icon("doc", 14), "Send latest report") : null;
  if (reportBtn) reportBtn.onclick = async () => {
    busy(reportBtn, true, "Sending…");
    try { await api(`/api/estates/properties/${p.id}/report/${latest.id}/send`, { method: "POST" }); toast("Report sent to the iMessage group"); rerender(); }
    catch (e) { chertGuard(e) || toast(e.message, "err"); } finally { busy(reportBtn, false); }
  };
  const person = (role, x) => el("div", { class: "imessage-person" }, el("span", { class: "avatar", text: initials(x.name || role) }),
    el("div", { class: "grow" }, el("strong", { text: x.name || role }), el("span", { text: x.phone || "No phone number" })),
    x.phone ? el("a", { class: "btn btn-secondary btn-sm", href: "sms:" + String(x.phone).replace(/[^0-9+.-]/g, "") }, icon("chat", 14), "Message") : null);
  const activity = messages.length ? messages.map((ev) => {
    const cls = ev.classification || {};
    const who = ev.direction === "out" ? "Tally" : ev.role === "landlord" ? (ll.name || "Manager") : ev.role === "tenant" ? (tn.name || "Resident") : (ev.actor || "Group");
    return el("div", { class: "imessage-event" }, el("span", { class: "imessage-event-icon" }, icon(ev.kind === "alert" ? "alert" : "chat", 15)),
      el("div", { class: "grow" }, el("div", { class: "imessage-event-top" }, el("strong", { text: who }), el("span", { text: ago(ev.ts) })), el("p", { text: cls.summary || ev.text || ((ev.attachments || []).length ? "Shared a photo" : "iMessage activity") })),
      cls.urgent ? el("span", { class: "tag red", text: "Urgent" }) : null);
  }) : [el("div", { class: "imessage-empty" }, el("strong", { text: "No activity yet" }), el("span", { text: "Messages from the group show up here as a short operations record." }))];
  put(body,
    el("section", { class: "card imessage-handoff" },
      el("div", { class: "imessage-handoff-copy" }, el("span", { class: "imessage-mark" }, icon("chat", 26)),
        el("div", null, el("div", { class: "eyebrow", text: "Connected iMessage" }), el("h2", { text: "The conversation lives in Messages" }),
          el("p", { class: "muted", text: `Open Apple's Messages app and choose “${p.name}”. Tally stays in the group and brings the useful activity back here.` }))),
      el("div", { class: "imessage-handoff-actions" }, el("a", { class: "btn btn-primary", href: "sms:" }, icon("chat", 15), "Open Messages"),
        el("button", { class: "btn btn-secondary", onclick: () => copyText(p.name, "Group name copied") }, icon("copy", 14), "Copy group name"))),
    el("div", { class: "imessage-layout" },
      el("section", { class: "card" }, el("div", { class: "imessage-section-head" }, el("div", null, el("div", { class: "eyebrow", text: "Synced record" }), el("h2", { text: "Recent iMessage activity" })),
        el("button", { class: "btn btn-ghost btn-sm", onclick: rerender }, icon("refresh", 14), "Refresh")), el("div", null, activity)),
      el("aside", { class: "imessage-side" },
        el("section", { class: "card" }, el("div", { class: "imessage-section-head" }, el("div", null, el("div", { class: "eyebrow", text: "Participants" }), el("h2", { text: "Contacts" }))),
          person("Manager", ll), p.residents.map((x) => person("Resident", x))),
        el("section", { class: "card imessage-automation" }, el("div", { class: "eyebrow", text: "From the dashboard" }), el("h3", { text: "Send reports to the same group" }),
          el("p", { text: "Reports and important updates go to the group without turning the dashboard into another inbox." }),
          reportBtn || el("span", { class: "small muted", text: "A report action appears after an inspection is ready." })))));
}

// ---------- timeline ----------
async function renderTimeline(body, p) {
  const ev = ((await api(`/api/estates/properties/${p.id}/timeline?limit=500`)).events || []).slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const byPhone = Object.fromEntries((p.residents || []).filter((r) => r.phone).map((r) => [r.phone, r.name]));
  const dueText = (iso) => { const d = new Date(iso + "T12:00:00"); return isNaN(d) ? iso : d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }); };
  let filter = "all";
  const F = [["all", "Everything"], ["maintenance_request", "Repairs"], ["agreement", "Agreements"], ["payment", "Payments"], ["evidence", "Evidence"], ["system", "Reports"]];
  const chipsWrap = el("div", { class: "filters" });
  const list = el("div", { class: "tl" });
  const draw = () => {
    rc(chipsWrap, ...F.map(([k, l]) => el("button", { class: "chip", "aria-pressed": String(filter === k), onclick: () => { filter = k; draw(); } }, l)));
    const items = ev.filter((e) => filter === "all" ? e.kind !== "message" || (e.classification || {}).kind !== "chitchat" : filter === "system" ? e.kind === "system" : (e.classification || {}).kind === filter);
    rc(list, ...(items.length ? items.map((e) => {
      const cls = e.classification || {};
      const tone = cls.urgent ? "red" : cls.kind === "maintenance_request" ? (e.resolved ? "green" : "amber") : cls.kind === "agreement" ? "blue" : e.kind === "system" ? "green" : "";
      const who = e.direction === "out" || e.kind === "system" ? "Tally" : e.role === "landlord" ? ((p.landlord || {}).name || "Manager") : e.role === "tenant" ? (byPhone[e.actor] || "Resident") : cap(e.role && e.role !== "guest" ? e.role : "") || e.actor;
      const resolveBtn = cls.kind === "maintenance_request" ? el("button", { class: "btn btn-sm " + (e.resolved ? "btn-secondary" : "btn-primary"), onclick: async () => {
        try { await api(`/api/estates/properties/${p.id}/events/${e.id}`, { method: "PATCH", body: { resolved: !e.resolved } }); e.resolved = !e.resolved; draw(); } catch (er) { toast(er.message, "err"); }
      } }, e.resolved ? "Reopen" : "Mark fixed") : null;
      const d = toDate(e.ts);
      return el("div", { class: "tl-item " + tone }, el("div", { class: "when", text: `${d ? d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""} · ${who}` }),
        el("div", { class: "t", text: cls.summary || e.text || "Photo" }),
        el("div", { class: "row" }, MSGKIND[cls.kind] ? el("span", { class: "tag " + MSGKIND[cls.kind][1], text: MSGKIND[cls.kind][0] }) : null, cls.urgent ? el("span", { class: "tag red", text: "Urgent" }) : null,
          cls.due ? el("span", { class: "tag blue" }, icon("clock", 12), "Due " + dueText(cls.due)) : null, e.resolved ? el("span", { class: "tag green", text: "Fixed" }) : null, resolveBtn));
    }) : [el("div", { class: "muted", style: { padding: "20px 0" }, text: "Nothing logged here yet." })]));
  };
  draw();
  put(body, chipsWrap, el("div", { class: "card card-pad" }, list));
}

// ---------- details ----------
function renderDetails(body, p) {
  const name = el("input", { class: "input", placeholder: "Name" }), phone = el("input", { class: "input", placeholder: "+15551234567", inputmode: "tel" }), trade = el("input", { class: "input", placeholder: "Plumber" });
  const add = el("button", { class: "btn btn-secondary" }, icon("plus"), "Add contractor");
  add.onclick = async () => { try { await api(`/api/estates/properties/${p.id}/contractors`, { method: "POST", body: { name: name.value, phone: phone.value, trade: trade.value } }); toast("Contractor added"); rerender(); } catch (e) { toast(e.message, "err"); } };
  const row = (label, x) => el("div", { class: "check" }, el("span", { class: "avatar", text: initials(x.name || label) }), el("div", { class: "grow" }, el("div", { style: { fontWeight: 500 }, text: x.name || "—" }),
    el("div", { class: "small muted", text: `${label}${x.phone ? " · " + x.phone : ""}${x.trade ? " · " + x.trade : ""}` })));
  put(body, el("div", { class: "two", style: { marginTop: 0 } },
    el("div", { class: "card card-pad" }, el("div", { class: "row", style: { marginBottom: "6px" } }, el("h2", { class: "grow", text: "Unit" }), el("button", { class: "btn btn-secondary btn-sm", onclick: () => openUnitDialog(p) }, "Edit")),
      el("div", { class: "checks" },
        el("div", { class: "check" }, el("div", { class: "grow" }, el("div", { class: "small muted", text: "Location" }), el("div", { text: unitLine(p) || "—" }))),
        el("div", { class: "check" }, el("div", { class: "grow" }, el("div", { class: "small muted", text: "Address" }), el("div", { text: p.address || "—" }))),
        row("Property manager", p.landlord || {}), (p.contractors || []).map((c) => row("Contractor", c)))),
    el("div", { class: "card card-pad stack" }, el("h2", { text: "Add a contractor" }),
      el("p", { class: "small muted", style: { margin: 0 }, text: "Contractors join the iMessage group when you recreate it, and their after-photos are filed against the repair." }),
      el("div", { class: "grid3" }, name, phone, trade), el("div", null, add))),
    el("div", { class: "card card-pad", style: { marginTop: "20px", borderColor: "color-mix(in srgb, var(--red) 30%, var(--line))" } },
      el("div", { class: "row" }, el("div", { class: "grow" }, el("h3", { text: "Delete unit" }), el("div", { class: "small muted", text: "Removes the unit, its residents' records, every inspection, its footage, reports and message log. An iMessage group stays on people's phones." })),
        el("button", { class: "btn btn-danger", onclick: async () => {
          if (prompt(`Type the unit name to delete it:\n${p.name}`) !== p.name) return;
          try { await api(`/api/estates/properties/${p.id}`, { method: "DELETE" }); toast("Unit deleted"); await loadProps(); location.hash = "#/units"; } catch (e) { toast(e.message, "err"); }
        } }, "Delete unit"))));
}
