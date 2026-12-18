// Settings: your account, staff (admins), integrations, outbox and advanced options.
import { $, el, icon, rc } from "../core/dom.js";
import { ago, cap, initials } from "../core/format.js";
import { api, chertGuard } from "../core/api.js";
import { busy, copyText, toast } from "../core/toast.js";
import { DEMO, S, rerender, store } from "../core/state.js";
import { crumbs, loadStatus, pageIntro, sampleBtn } from "../ui/common.js";
import { signOut } from "./login.js";

export async function viewSettings() {
  crumbs(["Settings"]);
  await loadStatus();
  const st = S.status || {};
  const ok = (good, label, detail, env) => el("div", { class: "check" }, el("span", { class: "st " + (good ? "ok" : "no") }, icon(good ? "check" : "alert", 12)),
    el("div", { class: "grow" }, el("div", { class: "check-t" }, el("span", { text: label }), el("span", { class: "check-state " + (good ? "ok" : "no"), text: good ? "Connected" : "Needs setup" })),
      detail ? el("div", { class: "small muted" }, detail) : null,
      env && env.length ? el("div", { class: "env" }, env.map((k) => el("code", { text: k }))) : null));
  const missing = st.facetime_missing || [];
  const setup = [
    ["FaceTime walkthrough calls", !missing.length], ["Text links (Twilio)", !!st.sms_configured], ["AI vision + reports", st.ai_mode === "live"],
    ["Voice summaries", !!st.elevenlabs], ["iMessage (Chert)", !!st.connected && !!st.webhook_secret],
  ];
  const done = setup.filter(([, good]) => good).length;
  const setupBar = el("div", { class: "card card-pad setup-bar" },
    el("div", { class: "grow" }, el("h2", { text: done === setup.length ? "Everything is connected" : `Setup: ${done} of ${setup.length} connected` }),
      el("div", { class: "small muted", text: done === setup.length ? "Calls, texts, reports and iMessage are all live." : "Tally works without these, but each one unlocks part of the walkthrough flow. Keys go in the server environment." })),
    el("div", { class: "setup-steps", role: "img", "aria-label": `${done} of ${setup.length} integrations connected` }, setup.map(([name, good]) => el("span", { class: good ? "on" : "", title: `${name}: ${good ? "connected" : "needs setup"}` }))));
  const card = (title, ...kids) => el("div", { class: "card card-pad" }, el("h2", { text: title, style: { marginBottom: "8px" } }), ...kids);

  // ---- account ----
  const me = S.me;
  const account = card("Your account",
    me ? el("div", { class: "check" }, el("span", { class: "avatar t", text: initials(me.name || me.email) }),
      el("div", { class: "grow" }, el("div", { style: { fontWeight: 500 }, text: me.name || me.email }), el("div", { class: "small muted", text: `${me.email} · ${cap(me.role)}` })),
      el("button", { class: "btn btn-secondary btn-sm", onclick: signOut }, icon("logout", 14), "Sign out"))
      : S.auth && S.auth.enabled === false && !DEMO ? firstAdmin()
      : el("p", { class: "small muted", style: { margin: 0 }, text: DEMO ? "Demo mode: no account needed." : "Not signed in." }));

  // ---- integrations ----
  const hookUrl = (st.public_base_url || location.origin) + (st.webhook_path || "/webhooks/chert");
  const phone = el("input", { class: "input", placeholder: "+15551234567", value: store.get("testPhone", ""), inputmode: "tel", "aria-label": "Test phone number" });
  const testBtn = el("button", { class: "btn btn-secondary" }, icon("send"), "Send test");
  testBtn.onclick = async () => {
    store.set("testPhone", phone.value.trim()); busy(testBtn, true, "Sending…");
    try { await api("/api/estates/test-send", { method: "POST", body: { phone: phone.value.trim(), text: "Tally is connected. Walkthrough records and reports will come from this number.", effect: "" } }); toast("Sent. Check your phone"); }
    catch (e) { chertGuard(e) || toast(e.message, "err"); } finally { busy(testBtn, false); }
  };
  const calls = card("Walkthrough calls",
    el("div", { class: "checks" },
      ok(!missing.length, "FaceTime walkthrough calls", missing.length ? "Tally calls residents on FaceTime through Chert and LiveKit. Add these to the server environment:" : "Outbound calls need the Tally call agent running", missing),
      ok(!!st.sms_configured, st.sms_configured ? "Text links for Android and any phone (Twilio)" : "Text links need Twilio credentials",
        st.sms_configured ? "Secure walkthrough links can be texted to Android or iPhone" : "Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and a sender number or Messaging Service SID"),
      ok(st.ai_mode === "live", "Vision + reports (OpenAI)", st.ai_mode === "live" ? "Live" : "Add an OpenAI key and disable offline demo mode"),
      ok(!!st.elevenlabs, "Transcripts + voice summaries (ElevenLabs)", st.elevenlabs ? "Connected" : "Add an ElevenLabs API key and voice id")));
  const chert = card("iMessage (Chert)",
    el("div", { class: "checks" },
      ok(st.connected, "API credentials", st.connected ? `Tenant ${st.tenant}` : "Add the Chert signing secret and tenant in the server environment"),
      ok(!!st.line_phone, "Your Chert number", st.line_phone || "Add the phone line used to create groups"),
      ok(!!st.webhook_secret, "Webhook signing secret", st.webhook_secret ? (st.last_webhook && st.last_webhook.at ? `Last event ${ago(st.last_webhook.at)}` : "Waiting for the first event") : "Add the Chert webhook secret")),
    el("div", { class: "form-section", text: "Webhook URL", style: { margin: "16px 0 8px" } }),
    el("div", { class: "codebox" }, el("span", { class: "grow", text: hookUrl }), el("button", { class: "btn btn-ghost btn-sm", "aria-label": "Copy webhook URL", onclick: () => copyText(hookUrl) }, icon("copy", 14))),
    el("div", { class: "form-section", text: "Test send", style: { margin: "16px 0 8px" } }),
    el("div", { class: "row" }, el("div", { class: "grow", style: { minWidth: "180px" } }, phone), testBtn));

  // ---- advanced ----
  const keyIn = el("input", { class: "input", type: "password", placeholder: "Server API key (scripts and legacy setups)", value: store.get("key", ""), autocomplete: "off" });
  keyIn.onchange = () => { store.set("key", keyIn.value.trim()); toast("Saved"); rerender(); };
  const advanced = el("details", { class: "advanced" }, el("summary", { text: "Advanced" }),
    el("div", { class: "two", style: { marginTop: "12px" } },
      card("API key", el("p", { class: "small muted", style: { marginTop: 0 }, text: "Only needed when this server uses a shared MECHUS_API_KEY instead of staff sign-in." }), el("label", { class: "field" }, el("span", { text: "API key" }), keyIn)),
      card("Tools", el("div", { class: "row" }, el("a", { class: "btn btn-secondary", href: "?demo#/home" }, "Open demo data"), sampleBtn(),
        el("a", { class: "btn btn-ghost", href: "#/meetings" }, icon("video", 15), "Meeting assistant (legacy)")))));

  const staffCard = me && me.role === "admin" ? el("div", { class: "card", style: { marginTop: "20px" } }) : null;
  const outboxCard = el("div", { class: "card", style: { marginTop: "20px" } });
  rc($("view"), pageIntro("Settings"), setupBar,
    el("div", { class: "two", style: { marginTop: 0 } }, el("div", { class: "stack" }, account, calls), el("div", { class: "stack" }, chert)),
    staffCard, outboxCard, advanced);
  if (staffCard) loadStaff(staffCard);
  loadOutbox(outboxCard);
}

// Sign-in is off: anyone who reaches this server has full access. Creating the first
// admin turns sign-in on for everyone, including this browser.
function firstAdmin() {
  const name = el("input", { class: "input", placeholder: "Full name", autocomplete: "name" });
  const email = el("input", { class: "input", type: "email", placeholder: "you@company.com", required: "", autocomplete: "username" });
  const password = el("input", { class: "input", type: "password", placeholder: "At least 10 characters", minlength: "10", required: "", autocomplete: "new-password" });
  const go = el("button", { class: "btn btn-primary", type: "submit" }, icon("shield", 15), "Turn on sign-in");
  const form = el("form", { class: "stack", style: { gap: "10px" } },
    el("p", { class: "small muted", style: { margin: 0 }, text: "Staff sign-in is off, so anyone who can reach this server can use the dashboard. Create the first admin account to require sign-in." }),
    el("label", { class: "field" }, el("span", { text: "Name" }), name), el("label", { class: "field" }, el("span", { text: "Work email" }), email),
    el("label", { class: "field" }, el("span", { text: "Password" }), password), el("div", null, go));
  form.onsubmit = async (e) => {
    e.preventDefault(); busy(go, true, "Creating…");
    try {
      await api("/api/auth/staff", { method: "POST", body: { name: name.value.trim(), email: email.value.trim(), password: password.value, role: "admin" } });
      toast("Sign-in is on. Sign in with the account you just created.");
      setTimeout(() => location.reload(), 900);
    } catch (err) { toast(err.message, "err"); busy(go, false); }
  };
  return form;
}

async function loadStaff(box) {
  let staff = [];
  try { staff = (await api("/api/auth/staff")).staff || []; } catch (e) { rc(box, el("div", { class: "none", text: e.message })); return; }
  const f = { name: el("input", { class: "input", placeholder: "Full name", required: "" }), email: el("input", { class: "input", type: "email", placeholder: "name@company.com", required: "" }),
    password: el("input", { class: "input", type: "password", placeholder: "At least 10 characters", minlength: "10", required: "", autocomplete: "new-password" }),
    role: el("select", { class: "input" }, el("option", { value: "staff", text: "Staff" }), el("option", { value: "admin", text: "Admin" })) };
  const add = el("button", { class: "btn btn-primary", type: "submit" }, icon("plus"), "Add staff member");
  const form = el("form", { class: "tenant-add", style: { padding: "0 22px 22px" } },
    el("label", { class: "field" }, el("span", { text: "Name" }), f.name), el("label", { class: "field" }, el("span", { text: "Email" }), f.email),
    el("label", { class: "field" }, el("span", { text: "Temporary password" }), f.password), el("label", { class: "field" }, el("span", { text: "Role" }), f.role), add);
  form.onsubmit = async (e) => {
    e.preventDefault(); busy(add, true, "Adding…");
    try { await api("/api/auth/staff", { method: "POST", body: { name: f.name.value.trim(), email: f.email.value.trim(), password: f.password.value, role: f.role.value } }); toast("Staff member added. Share the temporary password with them privately."); loadStaff(box); }
    catch (err) { toast(err.message, "err"); busy(add, false); }
  };
  const toggle = (u) => el("button", { class: "btn btn-ghost btn-sm", disabled: (S.me && S.me.id === u.id) || DEMO || null, onclick: async () => {
    try { await api(`/api/auth/staff/${u.id}`, { method: "PATCH", body: { active: !u.active } }); toast(u.active ? "Access removed" : "Access restored"); loadStaff(box); } catch (e) { toast(e.message, "err"); }
  } }, u.active ? "Remove access" : "Restore access");
  const reset = (u) => el("button", { class: "btn btn-ghost btn-sm", disabled: DEMO || null, onclick: async () => {
    const pw = prompt(`New temporary password for ${u.name || u.email} (at least 10 characters). They'll be signed out everywhere.`);
    if (!pw) return;
    try { await api(`/api/auth/staff/${u.id}`, { method: "PATCH", body: { password: pw } }); toast("Password reset. Share it with them privately."); } catch (e) { toast(e.message, "err"); }
  } }, "Reset password");
  rc(box, el("div", { class: "card-head" }, el("h2", { class: "grow", text: "Staff" }), el("span", { class: "count-meta", text: String(staff.length) })),
    el("p", { class: "small muted", style: { margin: "4px 22px 8px" }, text: "Everyone who can sign in to this dashboard. Admins can add staff and change access." }),
    el("div", null, staff.map((u) => el("div", { class: "list-row" }, el("span", { class: "avatar t", text: initials(u.name || u.email) }),
      el("div", { class: "grow" }, el("div", { class: "t", text: u.name || u.email }), el("div", { class: "s", text: `${u.email} · ${cap(u.role)}${u.active ? "" : " · no access"}` })),
      el("div", { class: "acts" }, reset(u), toggle(u))))),
    el("div", { class: "form-section", style: { margin: "16px 22px 10px" }, text: "Add a staff member" }), form);
}

async function loadOutbox(box) {
  let entries = [];
  try { entries = (await api("/api/estates/outbox")).entries || []; } catch { entries = []; }
  const tone = { read: "green", pending: "amber", sending: "amber", retrying: "amber", failed: "red" };
  rc(box, el("div", { class: "card-head" }, el("h2", { class: "grow", text: "Outbox" }), el("button", { class: "btn btn-ghost btn-sm", onclick: () => loadOutbox(box) }, icon("refresh", 14), "Refresh")),
    el("p", { class: "small muted", style: { margin: "4px 22px 6px" }, text: "Everything Tally sends through iMessage. Failed sends retry automatically with backoff; nothing is sent twice." }),
    el("div", { style: { padding: "4px 0 8px" } }, entries.length ? entries.slice(0, 40).map((e) => el("div", { class: "list-row" },
      el("span", { class: "ico " + (tone[e.status] || "") }, icon(e.status === "failed" ? "alert" : "send")),
      el("div", { class: "grow" }, el("div", { class: "t", text: e.preview }), el("div", { class: "s", text: `${e.property || "—"} · ${String(e.op || "").replace("_", " ")} · attempt ${e.attempts}/${e.max_attempts}${e.error ? " · " + e.error : ""}` })),
      el("div", { class: "acts" }, el("span", { class: "tag " + (tone[e.status] || ""), text: e.status }),
        ["failed", "retrying"].includes(e.status) ? el("button", { class: "btn btn-secondary btn-sm", onclick: async () => { try { await api(`/api/estates/outbox/${e.id}/retry`, { method: "POST" }); toast("Retrying"); } catch (er) { toast(er.message, "err"); } loadOutbox(box); } }, "Retry") : null,
        ["pending", "retrying"].includes(e.status) ? el("button", { class: "btn btn-ghost btn-sm", onclick: async () => { try { await api(`/api/estates/outbox/${e.id}/cancel`, { method: "POST" }); } catch (er) { toast(er.message, "err"); } loadOutbox(box); } }, "Cancel") : null)))
      : [el("div", { class: "muted small", style: { padding: "12px 22px" }, text: "Nothing sent yet." })]));
}
