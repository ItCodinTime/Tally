// Legacy meeting assistant (Zoom / FaceTime). Not in the nav; reachable from Settings → Advanced and /meetings.
import { $, el, icon, rc } from "../core/dom.js";
import { ago, cap, clock, initials } from "../core/format.js";
import { api } from "../core/api.js";
import { busy, toast } from "../core/toast.js";
import { DEMO, S, every, store } from "../core/state.js";
import { callFailure } from "../core/calls.js";
import { crumbs, loadProps, pageIntro } from "../ui/common.js";

export async function viewMeetings() {
  crumbs(["Settings", "#/settings"], ["Meeting assistant"]);
  await loadProps();
  const meeting = { id: store.get("meeting", ""), active: false };
  const link = el("input", { class: "input meeting-link", type: "text", inputmode: "url", placeholder: "Paste a Zoom or FaceTime link, or enter a phone number or Apple ID", autocomplete: "off", "aria-label": "Meeting link or phone number" });
  // A phone number or Apple ID email is dialed as an outbound FaceTime call.
  const isHandle = (raw) => /^\+?[\d\s().-]{8,20}$/.test(raw) || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw);
  const isFaceTime = (raw) => isHandle(raw) || raw.toLowerCase().includes("facetime.apple.com") || raw.toLowerCase().startsWith("facetime:");
  const callType = el("select", { class: "input", "aria-label": "FaceTime call type" },
    el("option", { value: "video", text: "Video call" }), el("option", { value: "audio", text: "Audio call" }), el("option", { value: "move_out", text: "Move-out walkthrough" }));
  const callTypeField = el("label", { class: "field", style: { display: "none" } }, el("span", { text: "FaceTime call type" }), callType);
  const property = el("select", { class: "input" }, el("option", { value: "", text: "No unit attached" }), S.props.map((p) => el("option", { value: p.id, text: p.name })));
  const displayName = el("input", { class: "input", value: store.get("meetingName", "Tally"), placeholder: "Tally" });
  const platform = el("span", { class: "meeting-platform", text: "Zoom or FaceTime" });
  const message = el("p", { class: "meeting-message", "aria-live": "polite" });
  const join = el("button", { class: "btn btn-primary meeting-join", type: "submit" }, icon("video", 16), "Join meeting");
  link.oninput = () => {
    const raw = link.value.trim().toLowerCase();
    platform.textContent = isHandle(raw) ? "FaceTime call" : isFaceTime(raw) ? "FaceTime" : raw.includes("zoom.us/") ? "Zoom" : "Zoom or FaceTime";
    callTypeField.style.display = isFaceTime(raw) ? "" : "none";
    rc(join, icon("video", 16), isHandle(raw) ? "Call" : "Join meeting");
    message.textContent = "";
  };
  const form = el("form", { class: "meeting-form" },
    el("div", { class: "meeting-form-head" }, el("div", null, el("h2", { text: "Send the assistant to a meeting" }),
      el("p", { class: "muted", text: "It joins, listens, and turns the conversation into a record." })), platform),
    el("div", { class: "meeting-link-row" }, link, join),
    el("div", { class: "meeting-options" }, el("label", { class: "field" }, el("span", { text: "Unit context (optional)" }), property),
      el("label", { class: "field" }, el("span", { text: "Name shown in call" }), displayName), callTypeField),
    message);
  const statusLabel = el("span", { text: "Ready" });
  const statusPill = el("span", { class: "meeting-status" }, el("i"), statusLabel);
  const statusMeta = el("div", { class: "meeting-meta", text: "No active meeting" });
  const leave = el("button", { class: "btn btn-danger btn-sm", type: "button", hidden: true }, "Leave meeting");
  const transcript = el("div", { class: "meeting-transcript" });
  const recentList = el("div");
  rc($("view"), pageIntro("Meeting assistant", el("p", { class: "lede", text: "The earlier meeting assistant. It is not part of the Tally walkthrough flow." })),
    el("div", { class: "meeting-layout" },
      el("div", { class: "meeting-main" }, form, el("section", { class: "card" }, el("div", { class: "meeting-live-head" },
        el("div", null, el("div", { class: "meeting-kicker", text: "Live meeting" }), statusPill, statusMeta), leave), transcript)),
      el("div", { class: "meeting-side" }, el("aside", { class: "card" }, el("div", { class: "meeting-side-head" }, el("div", { class: "meeting-kicker", text: "History" }), el("h2", { text: "Recent meetings" })), recentList))));

  const setJoining = (on) => { join.disabled = on; join.replaceChildren(on ? el("span", { class: "spin" }) : icon("video", 16), on ? "Joining…" : "Join meeting"); };
  const renderTranscript = (lines) => {
    if (!lines.length) { rc(transcript, el("div", { class: "meeting-empty" }, el("strong", { text: meeting.active ? "Listening for the first words…" : "The transcript will appear here." }))); return; }
    rc(transcript, lines.slice(-80).map((line) => {
      const who = line.speaker || "Someone";
      const isBot = /mechus|tally/i.test(who);
      return el("div", { class: "meeting-line" + (isBot ? " mechus" : "") }, el("span", { class: "meeting-avatar", text: isBot ? "T" : initials(who) }),
        el("div", { class: "grow" }, el("div", { class: "meeting-speaker" }, el("b", { text: who }), line.timestamp ? el("span", { text: clock(line.timestamp) }) : null), el("p", { text: line.text || "" })));
    }));
    transcript.scrollTop = transcript.scrollHeight;
  };
  const renderStatus = (s) => {
    const raw = (s.status || (s.active ? "active" : "idle")).toLowerCase();
    const labels = { idle: "Ready", starting: "Starting", joining: "Joining", active: "In call", stopping: "Leaving", stopped: "Completed", error: "Needs attention" };
    meeting.active = ["starting", "joining", "active", "stopping"].includes(raw) || !!s.active;
    statusLabel.textContent = labels[raw] || cap(raw);
    statusPill.dataset.state = raw;
    const people = Array.isArray(s.participants) ? s.participants.length : 0;
    const backend = ({ facetime_chert: "FaceTime", facetime_web: "FaceTime", livekit_guest: "Browser walkthrough", zoom_sdk: "Zoom" })[s.join_backend] || "";
    statusMeta.textContent = [backend, people ? `${people} participant${people === 1 ? "" : "s"}` : "", s.facetime_phase_label || s.zoom_join_state || ""].filter(Boolean).join(" · ") || (meeting.active ? "Connecting to the call" : "No active meeting");
    leave.hidden = !meeting.active;
    renderTranscript(Array.isArray(s.live_transcripts) ? s.live_transcripts : []);
    const failed = s.worker_error || s.facetime_worker_error;
    if (failed && raw !== "active") { message.textContent = callFailure(failed); message.classList.add("call-error"); }
    else if (!failed) message.classList.remove("call-error");
  };
  const refreshStatus = async () => {
    try {
      if (!meeting.id) {
        const all = await api("/api/status");
        const active = (all.sessions || []).find((x) => x.active || ["starting", "joining", "active", "stopping"].includes(x.status));
        if (active) meeting.id = active.meeting_id;
      }
      if (!meeting.id) { renderStatus({ status: "idle", active: false }); return; }
      renderStatus(await api("/api/status?meeting_id=" + encodeURIComponent(meeting.id)));
      if (!DEMO) store.set("meeting", meeting.id);
    } catch (e) { message.textContent = e.message; }
  };
  const loadRecent = async () => {
    try {
      const rows = (await api("/api/meetings/list?limit=8")).meetings || [];
      rc(recentList, rows.length ? rows.map((m) => el("article", { class: "meeting-recent-row" },
        el("div", { class: "meeting-recent-top" }, el("strong", { text: m.title || "Meeting" }), el("span", { text: ago(m.generated_at) })),
        m.executive_summary_preview ? el("p", { text: m.executive_summary_preview }) : null))
        : [el("div", { class: "meeting-empty compact" }, el("span", { text: "No completed meetings yet." }))]);
    } catch (e) { rc(recentList, el("div", { class: "meeting-empty compact" }, el("span", { text: e.message }))); }
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const meetingLink = link.value.trim();
    if (!meetingLink) { message.textContent = "Paste a meeting link or type a phone number first."; link.focus(); return; }
    if (!isFaceTime(meetingLink) && !/^https?:\/\//i.test(meetingLink)) { message.textContent = "Enter a full link, phone number, or Apple ID email."; link.focus(); return; }
    setJoining(true); message.textContent = "";
    const body = { meeting_link: meetingLink, user_id: store.get("user", "landlord"), display_name: displayName.value.trim() || "Tally" };
    if (property.value) Object.assign(body, { team_id: property.value, shared_context: true, share_to_team_context: true });
    if (isFaceTime(meetingLink)) {
      const kind = callType.value;
      const inspecting = kind === "move_in" || kind === "move_out";
      Object.assign(body, { join_backend: "facetime_chert", video: kind !== "audio" }, inspecting ? { inspect_mode: kind, inspect_unit: property.value || "default" } : {});
      if (isHandle(meetingLink)) body.meeting_link = /@/.test(meetingLink) ? meetingLink : meetingLink.replace(/[\s().-]/g, "");
    }
    try {
      const d = await api("/api/join-meeting", { method: "POST", body });
      meeting.id = d.meeting_id || d.session_group_id || "";
      store.set("meeting", meeting.id); store.set("meetingName", body.display_name);
      toast(d.message || "Joining the meeting.");
      await refreshStatus();
    } catch (e) { message.textContent = e.message; }
    finally { setJoining(false); }
  };
  leave.onclick = async () => {
    if (!meeting.id) return;
    busy(leave, true, "Leaving…");
    try { await api("/api/stop", { method: "POST", body: { meeting_id: meeting.id } }); toast("Left the meeting."); await refreshStatus(); await loadRecent(); }
    catch (e) { message.textContent = e.message; }
    finally { busy(leave, false); }
  };
  await Promise.all([refreshStatus(), loadRecent()]);
  every(2500, refreshStatus);
}
