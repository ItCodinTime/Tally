// Formatting helpers and the label tables used across views.

export const money = (n) => "$" + Math.round(n || 0).toLocaleString();
export const range = (lo, hi) => (lo || hi) ? (lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`) : "$0";
export const initials = (s) => (s || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
export const cap = (s) => (s || "").charAt(0).toUpperCase() + (s || "").slice(1);
export const plural = (n, word, many) => `${n} ${n === 1 ? word : (many || word + "s")}`;
export const compact = (n) => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "m" : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k" : String(Math.round(n || 0));

export const toDate = (ts) => {
  if (ts == null || ts === "") return null;
  const d = typeof ts === "number" ? new Date(ts < 1e12 ? ts * 1000 : ts) : new Date(ts);
  return isNaN(d) ? null : d;
};
export function ago(ts) {
  const d = toDate(ts); if (!d) return "";
  const s = (Date.now() - d) / 1000;
  if (s < 60) return "just now"; if (s < 3600) return Math.floor(s / 60) + "m ago"; if (s < 86400) return Math.floor(s / 3600) + "h ago";
  if (s < 172800) return "yesterday"; return d.toLocaleDateString([], { month: "short", day: "numeric" });
}
export const clock = (ts) => { const d = toDate(ts); return d ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""; };
export const mmss = (t) => t == null ? "" : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

const GRADS = ["#e9f7b8", "#fbe0d6", "#eceee9", "#f4ead0", "#e1e9e3", "#e4eaf1"];
export const gradFor = (s) => { let h = 0; for (const c of s || "") h = (h * 31 + c.charCodeAt(0)) >>> 0; return GRADS[h % GRADS.length]; };

export const KIND = { move_in: "Move-in", move_out: "Move-out", routine: "Routine", job: "Job check", survey: "Survey" };
export const CAT = {
  defect: ["Documented", "blue"], new_damage: ["New damage", "red"], pre_existing: ["Pre-existing", "blue"],
  wear_and_tear: ["Normal wear", ""], cleaning: ["Cleaning", "amber"], missing: ["Missing", "red"], resolved: ["Resolved", "green"],
};
export const MSGKIND = { maintenance_request: ["Repair", "amber"], evidence: ["Evidence", "blue"], agreement: ["Agreement", "accent"], payment: ["Payment", "green"], scheduling: ["Schedule", ""], question: ["Question", ""], chitchat: null };
export const LANGS = [["en", "English"], ["es", "Spanish"], ["fr", "French"], ["pt", "Portuguese"], ["zh", "Chinese"], ["hi", "Hindi"], ["ar", "Arabic"], ["de", "German"]];
