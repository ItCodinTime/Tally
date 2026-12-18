// FaceTime / browser walkthrough call helpers.
import { api } from "./api.js";
import { DEMO } from "./state.js";
import { toast } from "./toast.js";

// Why a FaceTime call failed, in plain words. Raw text comes from the call worker.
export function callFailure(raw) {
  const s = String(raw || "");
  if (!s) return "";
  if (/recipient_not_verified/i.test(s)) return "Call refused: this number isn't verified on your FaceTime line yet. Shared Chert lines can only call verified recipients. Verify the number in Chert, then try again.";
  if (/line_busy/i.test(s)) return "Someone else is using the line.";
  if (/before it was answered|not_answered|did not connect/i.test(s)) return "No answer: the call rang for about 30 seconds and was not picked up. It shows as a FaceTime call from your Chert line's name and number.";
  if (/not configured|missing env/i.test(s)) return "FaceTime calling isn't set up on this server: " + s;
  if (/Chert refused the call/i.test(s)) return s.replace(/\s*\(meeting_id=[^)]*\)/, "").replace(/\s*request_id=\S+/, "");
  return "The call failed: " + s;
}

// After a call is started, poll it briefly and report a refusal or no-answer loudly.
export function watchCall(meetingId, onFail) {
  if (!meetingId || DEMO) return;
  let tries = 0;
  const tick = async () => {
    tries += 1;
    let s = null;
    try { s = await api("/api/status?meeting_id=" + encodeURIComponent(meetingId)); } catch { /* keep trying */ }
    const state = s ? String(s.status || "").toLowerCase() : "";
    const err = s && (s.worker_error || s.facetime_worker_error);
    if (state === "error" || (err && state !== "active")) { const msg = callFailure(err || "the call ended with an error"); toast(msg, "err"); if (onFail) onFail(msg); return; }
    if (state === "active" || state === "stopped" || tries > 40) return;
    setTimeout(tick, 2000);
  };
  setTimeout(tick, 1500);
}
