// Client-side sample data for /dashboard?demo. Nothing here talks to a server or sends anything.

function svgPhoto(label, hue, mark) {
  const box = mark ? `<rect x="${mark[0]}" y="${mark[1]}" width="${mark[2]}" height="${mark[3]}" rx="10" fill="none" stroke="#d6452f" stroke-width="5"/>` : "";
  const s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><defs><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},28%,86%)"/><stop offset="1" stop-color="hsl(${hue},22%,74%)"/></linearGradient><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue + 20},30%,52%)"/><stop offset="1" stop-color="hsl(${hue + 20},34%,38%)"/></linearGradient></defs><rect width="800" height="600" fill="url(#w)"/><path d="M0 420 L800 420 L800 600 L0 600Z" fill="url(#f)"/><rect x="470" y="110" width="200" height="190" rx="6" fill="hsl(${hue},40%,94%)" stroke="hsl(${hue},20%,64%)" stroke-width="6"/><path d="M570 110v190M470 205h200" stroke="hsl(${hue},20%,64%)" stroke-width="5"/><rect x="90" y="230" width="150" height="190" rx="6" fill="hsl(${hue + 10},20%,62%)"/>${box}<text x="28" y="570" font-family="Inter,Arial" font-size="26" fill="rgba(255,255,255,.85)">${label}</text></svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(s);
}
const ASSETS = {};
export const demoAsset = (name) => ASSETS[name] || svgPhoto("", 30);

let D = null;
const now = () => Date.now() / 1000;
const DAY = 86400;

function init() {
  const t0 = now();
  const rooms = [["Living room", 34], ["Kitchen", 22], ["Bathroom", 200], ["Bedroom A", 260]];
  rooms.forEach(([r, h], i) => {
    ASSETS[`b${i}`] = svgPhoto(r + " · move-in", h);
    ASSETS[`a${i}`] = svgPhoto(r + " · move-out", h, [300 + i * 20, 160, 120, 110]);
    ASSETS[`d${i}`] = svgPhoto(r, h, [120, 300, 180, 90]);
  });
  const roomIdx = (room) => rooms.findIndex((r) => r[0] === room);
  const finding = (i, room, cat, desc, sev, low, high, review, reason, t) => ({ id: "x" + i, room, item: "", category: cat, description: desc, severity: sev, confidence: 0.8 + (i % 3) * 0.05,
    after: { image: `a${roomIdx(room)}` }, before: cat === "new_damage" || cat === "pre_existing" ? { image: `b${roomIdx(room)}` } : null,
    cost: { low, high, chargeable: low > 0, basis: low ? "Default price table (" + sev + ")" : "Not chargeable" }, review, reason, timestamp: { t },
    responsibility: { scope: low > 0 ? "undetermined" : "not_chargeable", resident_ids: [] } });
  const moFindings = [
    finding(1, "Living room", "new_damage", "Fist-sized hole in the drywall behind the door.", "moderate", 120, 300, "confirmed", "Not visible in move-in footage of the same wall.", 14),
    finding(2, "Living room", "wear_and_tear", "Light traffic wear on the floor by the sofa.", "minor", 0, 0, "pending", "Expected from normal use over a 12-month lease.", 22),
    finding(3, "Kitchen", "new_damage", "Burn mark on the countertop next to the stove.", "moderate", 160, 600, "pending", "Countertop was clean at move-in.", 41),
    finding(4, "Kitchen", "cleaning", "Grease build-up inside the oven.", "minor", 35, 110, "pending", "Beyond routine end-of-lease cleaning.", 47),
    finding(5, "Bathroom", "pre_existing", "Chipped tile at the base of the tub.", "minor", 0, 0, "confirmed", "Documented at move-in.", 63),
    finding(6, "Bedroom A", "missing", "Window blinds missing on the left window.", "moderate", 35, 110, "pending", "Present in move-in footage.", 88),
  ];
  const stagesDone = [["ingest", "Reading your footage", "38 keyframes from 3 files"], ["transcribe", "Transcribing narration (ElevenLabs)", "412 words · 2 speakers"], ["rooms", "Finding the rooms", "Living room, Kitchen, Bathroom, Bedroom A"], ["inspect", "Inspecting each room", "6 findings in 4 rooms"], ["costs", "Estimating repair costs", "$350–$1,120 chargeable"], ["evidence", "Marking up the evidence", "6 marked photos"], ["summary", "Recording the audio summary (ElevenLabs)", "38s voice summary"]].map(([key, label, detail]) => ({ key, label, detail, state: "done" }));
  const mo = { id: "i_demo_out", property_id: "p_demo", occupancy_id: "o_demo_1", kind: "move_out", status: "ready", progress: 1, stages: stagesDone, media: [{ id: "m1", filename: "moveout-walkthrough.mov", kind: "video" }, { id: "m2", filename: "kitchen.heic", kind: "photo" }],
    rooms: rooms.map(([r]) => ({ label: r, summary: "" })), findings: moFindings, totals: {}, share_token: "demo_token_out", processed_at: t0 - 3600, created_at: t0 - 4000, compare_to: "i_demo_in",
    summary_text: "Move-out report for The Nine · 4B is ready. I found four new issues across four rooms, mainly a hole behind the living room door and a burn on the kitchen counter, for an estimated $350 to $1,120 in chargeable repairs. Normal wear and the chipped tub tile from move-in are not counted. You review every item before anything is final.",
    audio: {}, warnings: [], responses: { x3: { response: "dispute", note: "The burn was there when I moved in; it's under the kettle in my move-in video.", respondent_name: "Penelope Reyes", identity_status: "verified_imessage", at: t0 - 1200 } },
    evidence_record: { state: "draft" } };
  const mi = { id: "i_demo_in", property_id: "p_demo", occupancy_id: "o_demo_1", kind: "move_in", status: "ready", progress: 1, stages: stagesDone, media: [{ id: "m0", filename: "movein.mov", kind: "video" }], rooms: mo.rooms,
    findings: [{ id: "y1", room: "Bathroom", category: "defect", description: "Chipped tile at the base of the tub.", severity: "minor", confidence: 0.86, after: { image: "d2" }, before: null, cost: { low: 0, high: 0, chargeable: false, basis: "Not chargeable (baseline)" }, review: "confirmed", reason: "Documented at move-in", timestamp: { t: 51 } }],
    share_token: "demo_token_in", processed_at: t0 - DAY * 300, created_at: t0 - DAY * 300, summary_text: "Move-in report for The Nine · 4B is ready. I documented four rooms and one existing issue, a chipped tub tile, so nobody gets charged for it later.", audio: {}, warnings: [], evidence_record: { state: "finalized", version: 1, custodian_name: "Dana Ortiz", finalized_at: new Date((t0 - DAY * 299) * 1000).toISOString(), manifest_sha256: "3f1c…demo" } };
  const unit = (id, name, community, building, u, extra = {}) => ({ id, name, community, building, unit: u, address: community === "Oak Street" ? "12 Oak St, Denton TX" : "2100 Nueces St, Austin TX", kind: "student_housing", chat_id: "", landlord: { name: "Dana Ortiz", phone: "+15125550101" }, tenant: {}, contractors: [], created_at: t0 - DAY * 320, ...extra });
  const props = [
    unit("p_demo", "The Nine · 4B", "The Nine at Austin", "Building A", "4B", { chat_id: "chat_demo", contractors: [{ name: "Westside Plumbing", phone: "+15125550177", trade: "Plumber" }] }),
    unit("p_demo2", "The Nine · 2A", "The Nine at Austin", "Building A", "2A"),
    unit("p_demo3", "The Nine · 5C", "The Nine at Austin", "Building B", "5C"),
    unit("p_demo4", "Oak Street · House 12", "Oak Street", "", "House 12"),
  ];
  const res = (id, name, phone, platform, pid, oid, bed, term) => ({ resident: { id, name, phone, mobile_platform: platform, property_id: pid }, occupancy: { id: oid, property_id: pid, resident_id: id, bed_label: bed, academic_term: term, status: "active" } });
  const people = [
    res("n_demo_1", "Penelope Reyes", "+15125550102", "apple", "p_demo", "o_demo_1", "Bed A", "2026–27"),
    res("n_demo_2", "Jordan Ellis", "+15125550103", "android", "p_demo", "o_demo_2", "Bed B", "2026–27"),
    res("n_demo_3", "Ana Lima", "+15125550104", "auto", "p_demo2", "o_demo_3", "Bed A", "2026–27"),
    res("n_demo_4", "Marcus Chen", "+15125550105", "apple", "p_demo2", "o_demo_4", "Bed B", "2026–27"),
    res("n_demo_5", "Priya Shah", "+15125550106", "apple", "p_demo3", "o_demo_5", "Bed A", "2026–27"),
    res("n_demo_6", "Sam Okafor", "+15125550107", "android", "p_demo4", "o_demo_6", "Room 1", "2026–27"),
    res("n_demo_7", "Lena Fischer", "+15125550108", "auto", "p_demo4", "o_demo_7", "Room 2", "2026–27"),
  ];
  const check = (mode, result, extra = {}) => ({ meeting_id: "demo-" + mode + Math.random().toString(36).slice(2, 6), mode, at: t0 - DAY * (mode === "move_in" ? 300 : 0.1), call_status: "stopped", result, error: "", current: "Tour complete", rooms: [], not_shown: [], findings: [], report_url: "", ...extra });
  const checks = {
    o_demo_1: { move_in: check("move_in", "passed"), move_out: check("move_out", "needs_review", { findings: [{ severity: "high", issue: "hole in the living room wall", surface: "wall" }, { severity: "medium", issue: "burn mark on the kitchen counter", surface: "counter" }], not_shown: ["bathroom: tub or shower"] }) },
    o_demo_2: { move_in: check("move_in", "passed"), move_out: null },
    o_demo_3: { move_in: check("move_in", "passed"), move_out: check("move_out", "passed") },
    o_demo_4: { move_in: check("move_in", "no_answer", { error: "not_answered" }), move_out: null },
    o_demo_5: { move_in: null, move_out: null },
    o_demo_6: { move_in: check("move_in", "incomplete", { not_shown: ["kitchen: oven"] }), move_out: null },
    o_demo_7: { move_in: null, move_out: null },
  };
  const events = [
    { id: "e1", kind: "message", direction: "out", actor: "Tally", text: "Hi! I'm Tally, the assistant for The Nine · 4B. I keep a shared log of this chat: repairs, photos, promises and dates.", ts: t0 - DAY * 6 },
    { id: "e2", kind: "message", direction: "in", role: "tenant", actor: "+15125550102", text: "The kitchen sink is leaking under the cabinet again", ts: t0 - DAY * 5, classification: { kind: "maintenance_request", urgent: true, summary: "Kitchen sink leaking under the cabinet" } },
    { id: "e4", kind: "message", direction: "in", role: "landlord", actor: "+15125550101", text: "On it. Westside Plumbing will come by Thursday morning.", ts: t0 - DAY * 5 + 900, classification: { kind: "agreement", urgent: false, summary: "Plumber visit Thursday morning", due: new Date((t0 + DAY * 2) * 1000).toISOString().slice(0, 10) } },
    { id: "e6", kind: "system", direction: "internal", actor: "Tally", text: "Move-out report ready: 6 findings, $350–$1,120 chargeable.", ts: t0 - 3600 },
    { id: "e7", kind: "walkthrough_invite_sms", direction: "out", actor: "Tally", text: "Texted private move-in walkthrough link", ts: t0 - DAY * 2 },
  ];
  D = { props, insps: { i_demo_out: mo, i_demo_in: mi }, people, checks, events: { p_demo: events }, sentLinks: {}, staff: [{ id: "u_demo_1", email: "dana@thenine.example", name: "Dana Ortiz", role: "admin", active: true }] };
  Object.values(D.insps).forEach(retotal);
}

const CHARGEABLE = ["new_damage", "cleaning", "missing"];
function retotal(i) {
  const fs = i.findings || [];
  const by = {}; fs.forEach((f) => { by[f.category] = (by[f.category] || 0) + 1; });
  const live = fs.filter((f) => f.review !== "dismissed" && f.cost && f.cost.chargeable && CHARGEABLE.includes(f.category));
  i.totals = { findings: fs.length, new_issues: fs.filter((f) => CHARGEABLE.includes(f.category)).length, pending_review: fs.filter((f) => f.review === "pending").length,
    chargeable_low: live.reduce((a, f) => a + f.cost.low, 0), chargeable_high: live.reduce((a, f) => a + f.cost.high, 0), by_category: by };
  i.reviewed = i.totals.pending_review === 0;
}
const card = (i) => ({ ...i, media_count: i.media.length, rooms: i.rooms.length, thumb: (i.findings[0] || {}).after ? i.findings[0].after.image : "" });
const propOf = (pid) => D.props.find((p) => p.id === pid);
const stateOf = (c) => !c ? "not_started" : c.result === "passed" ? "done" : c.result;

function residentRows() {
  return D.people.map(({ resident, occupancy }) => {
    const p = propOf(occupancy.property_id), c = D.checks[occupancy.id] || {};
    return { id: p.id, unit: p.name, address: p.address, community: p.community, building: p.building, resident, tenant: resident, occupancy,
      mobile_delivery: { channel: resident.mobile_platform === "apple" ? "facetime" : "sms" }, move_in: c.move_in || null, move_out: c.move_out || null,
      move_in_state: stateOf(c.move_in), move_out_state: stateOf(c.move_out), history: [c.move_in, c.move_out].filter(Boolean).length };
  });
}
const facets = (rows, keys) => Object.fromEntries(keys.map(([name, get]) => [name, [...new Set(rows.map(get).filter(Boolean))].sort()]));

function overview() {
  const rows = residentRows();
  const insps = Object.values(D.insps);
  const disputes = [];
  insps.forEach((i) => Object.entries(i.responses || {}).forEach(([fid, r]) => {
    if (r.response !== "dispute") return;
    const f = i.findings.find((x) => x.id === fid) || {};
    disputes.push({ property_id: i.property_id, property: propOf(i.property_id).name, inspection_id: i.id, finding_id: fid, respondent_name: r.respondent_name, note: r.note, identity_status: r.identity_status, description: f.description, ts: r.at });
  }));
  const walk = rows.filter((r) => ["not_started", "no_answer", "incomplete"].includes(r.move_in_state)).map((r) => ({
    property_id: r.id, unit: r.unit, occupancy_id: r.occupancy.id, resident_id: r.resident.id, resident_name: r.resident.name, mode: "move_in", state: r.move_in_state, ts: (r.move_in || {}).at || 0 }));
  const review = insps.filter((i) => i.status === "ready" && i.totals.pending_review).map((i) => ({ property_id: i.property_id, property: propOf(i.property_id).name, inspection_id: i.id, kind: i.kind, pending: i.totals.pending_review, ts: i.processed_at }));
  rows.filter((r) => r.move_out_state === "needs_review").forEach((r) => review.push({ property_id: r.id, property: r.unit, check: true, resident_name: r.resident.name, kind: "move_out", pending: r.move_out.findings.length, ts: r.move_out.at }));
  const mo = insps.filter((i) => i.kind === "move_out" && i.status === "ready");
  return {
    kpis: { properties: D.props.length, beds_total: rows.length, beds_recorded: rows.filter((r) => ["done", "needs_review"].includes(r.move_in_state)).length,
      items_to_review: insps.reduce((a, i) => a + (i.totals.pending_review || 0), 0) + disputes.length, pending_review: review.length, reminders_sent: 3,
      chargeable_low: mo.reduce((a, i) => a + i.totals.chargeable_low, 0), chargeable_high: mo.reduce((a, i) => a + i.totals.chargeable_high, 0), open_issues: 1 },
    queue: { review, disputes, walkthroughs: walk, failed: [] },
    activity: Array.from({ length: 30 }, (_, i) => ({ day_offset: i, events: [3, 6, 2, 9, 4, 3, 5][i % 7], findings: i === 0 ? 6 : 0 })),
    messages: D.events.p_demo.filter((e) => e.direction === "in").reverse().map((e) => ({ ...e, actor: e.role === "tenant" ? "Penelope Reyes" : "Dana Ortiz", property_id: "p_demo", property: "The Nine · 4B" })),
    today_messages: 0, attention: [],
  };
}

function readOnly() {
  throw new Error(new URLSearchParams(location.search).has("offline")
    ? "The live Tally server was offline when this page loaded, so you are seeing sample data. Reload the page to reconnect."
    : "Demo mode is read-only for this action. Open the dashboard without ?demo to use real data.");
}

export async function demoApi(path, opts = {}) {
  if (!D) init();
  await new Promise((r) => setTimeout(r, 100));
  const m = opts.method || "GET", body = opts.body || {};
  const [route, qs] = path.split("?");
  const q = new URLSearchParams(qs || "");
  let x;
  if (route === "/api/auth/me") return { enabled: false, user: null };
  if (route === "/api/status") return q.get("meeting_id") ? { meeting_id: q.get("meeting_id"), status: "idle", active: false, live_transcripts: [] } : { sessions: [], total_active: 0 };
  if (route.startsWith("/api/meetings/list")) return { meetings: [] };
  if (route === "/api/estates/status") return { connected: true, tenant: "tally-demo", line_phone: "+15125550100", line_id: true, webhook_secret: true, last_webhook: { at: now() - 1800 }, ai_mode: "live", elevenlabs: true, facetime_missing: [], sms_configured: true, webhook_path: "/webhooks/chert", public_base_url: "https://tally.example" };
  if (route === "/api/estates/overview") return overview();
  if (route === "/api/estates/residents") {
    let rows = residentRows();
    const all = rows;
    for (const k of ["community", "building"]) if (q.get(k)) rows = rows.filter((r) => r[k] === q.get(k));
    if (q.get("term")) rows = rows.filter((r) => r.occupancy.academic_term === q.get("term"));
    if (q.get("move_in")) rows = rows.filter((r) => r.move_in_state === q.get("move_in"));
    if (q.get("move_out")) rows = rows.filter((r) => r.move_out_state === q.get("move_out"));
    if (q.get("q")) { const s = q.get("q").toLowerCase(); rows = rows.filter((r) => [r.resident.name, r.unit, r.resident.phone].join(" ").toLowerCase().includes(s)); }
    return { residents: rows, total: rows.length, facets: facets(all, [["communities", (r) => r.community], ["buildings", (r) => r.building], ["terms", (r) => r.occupancy.academic_term]]) };
  }
  if (route === "/api/estates/inspections") {
    const disputed = (i) => Object.values(i.responses || {}).filter((r) => r.response === "dispute").length;
    const all = Object.values(D.insps).map((i) => ({ ...card(i), property: propOf(i.property_id), open_disputes: disputed(i) }));
    let rows = all;
    for (const k of ["status", "kind"]) if (q.get(k)) rows = rows.filter((i) => i[k] === q.get(k));
    for (const k of ["community", "building"]) if (q.get(k)) rows = rows.filter((i) => i.property[k] === q.get(k));
    if (q.get("review") === "pending") rows = rows.filter((i) => i.status === "ready" && i.totals.pending_review);
    if (q.get("review") === "disputed") rows = rows.filter((i) => i.open_disputes);
    return { inspections: rows.sort((a, b) => b.created_at - a.created_at), total: rows.length, next_cursor: null,
      facets: facets(all.map((i) => i.property), [["communities", (p) => p.community], ["buildings", (p) => p.building]]) };
  }
  if (route === "/api/estates/checks") return { reports: residentRows().filter((r) => r.move_out && r.move_out.result !== "in_progress").map((r) => ({ meeting_id: r.move_out.meeting_id, mode: "move_out", at: r.move_out.at, result: r.move_out.result, report_url: "#/reports",
    headline: r.move_out.result === "passed" ? `${r.resident.name} passed the move-out check at ${r.unit}.` : `${r.resident.name}'s move-out check at ${r.unit} needs your review: ${r.move_out.findings.length} issues found.`,
    counts: { areas: 12, ok: 12 - r.move_out.findings.length, issues: r.move_out.findings.length }, property: { id: r.id, name: r.unit }, tenant: r.resident.name })) };
  if (route === "/api/estates/properties" && m === "GET") return { properties: D.props.map((p) => {
    const ins = Object.values(D.insps).filter((i) => i.property_id === p.id).sort((a, b) => b.created_at - a.created_at);
    const ppl = D.people.filter((r) => r.occupancy.property_id === p.id);
    return { ...p, residents: ppl.map((r) => r.resident), occupancies: ppl.map((r) => r.occupancy), inspections: ins.length, latest: ins[0] ? card(ins[0]) : null };
  }) };
  if ((x = route.match(/^\/api\/estates\/properties\/([^/]+)$/)) && m === "GET") {
    const p = propOf(x[1]); if (!p) throw new Error("Not found");
    const ppl = D.people.filter((r) => r.occupancy.property_id === p.id);
    return { property: p, residents: ppl.map((r) => r.resident), occupancies: ppl.map((r) => r.occupancy), inspections: Object.values(D.insps).filter((i) => i.property_id === p.id).sort((a, b) => b.created_at - a.created_at).map(card) };
  }
  if ((x = route.match(/^\/api\/estates\/properties\/([^/]+)\/timeline/))) return { events: D.events[x[1]] || [] };
  if ((x = route.match(/^\/api\/estates\/inspections\/([^/]+)$/)) && m === "GET") return { inspection: D.insps[x[1]] };
  if ((x = route.match(/^\/api\/estates\/inspections\/([^/]+)\/findings(?:\/([^/]+))?$/)) && m === "PATCH") {
    const i = D.insps[x[1]], ids = x[2] ? [x[2]] : body.finding_ids || [];
    for (const f of i.findings.filter((f) => ids.includes(f.id))) {
      if (body.review) f.review = body.review;
      if (body.category) {
        f.category = body.category;
        f.cost = CHARGEABLE.includes(body.category)
          ? { low: f.cost.low || 50, high: f.cost.high || 150, chargeable: true, basis: "Default price table (" + f.severity + ")" }
          : { low: 0, high: 0, chargeable: false, basis: "Not chargeable (" + body.category.replace(/_/g, " ") + ")" };
      }
      if (body.cost_low != null) f.cost = { ...f.cost, low: body.cost_low, high: body.cost_high, chargeable: body.cost_low > 0 || body.cost_high > 0, basis: "Edited by staff" };
      if (body.note != null) f.note = String(body.note).slice(0, 400);
      if (body.responsibility) f.responsibility = body.responsibility;
      if (body.review || body.category || body.cost_low != null) { f.reviewed_at = now(); f.reviewed_by = "Dana Ortiz"; }
    }
    retotal(i); return { inspection: i, updated: ids.length };
  }
  if ((x = route.match(/^\/api\/estates\/residents\/([^/]+)$/)) && m === "PATCH") { const r = D.people.find((p) => p.resident.id === x[1]); if (r) Object.assign(r.resident, body); return { resident: r && r.resident }; }
  if (route === "/api/estates/walkthrough-links/bulk") {
    const results = (body.occupancy_ids || []).map((oid) => {
      const key = oid + body.inspect_mode;
      if (D.sentLinks[key] && !body.force) return { occupancy_id: oid, status: "skipped", reason: "A link was already texted in the last 30 minutes" };
      D.sentLinks[key] = now();
      return { occupancy_id: oid, status: body.send_sms ? "sent" : "created", url: "https://tally.example/walkthrough/demo" };
    });
    const n = (s) => results.filter((r) => r.status === s).length;
    return { results, sent: n("sent") + n("created"), skipped: n("skipped"), failed: n("failed") };
  }
  if (route.endsWith("/walkthrough-link")) return { walkthrough: { url: "https://tally.example/walkthrough/demo", meeting_id: "demo-browser-call" }, delivery: body.send_sms ? { provider: "twilio", status: "queued" } : undefined };
  if (route === "/api/estates/roster/import") {
    const lines = String(body.csv || "").trim().split(/\r?\n/).filter(Boolean);
    const head = (lines.shift() || "").toLowerCase().split(",").map((s) => s.trim());
    const rows = lines.map((line, i) => {
      const cells = line.split(",").map((s) => s.trim()), row = Object.fromEntries(head.map((h, j) => [h, cells[j] || ""]));
      const errors = []; if (!row.name) errors.push("name is required"); if (!row.unit) errors.push("unit is required"); if (!/^\+\d{8,15}$/.test(row.phone || "")) errors.push("phone must look like +15551234567");
      return { line: i + 2, ...row, action: errors.length ? "error" : "create", errors };
    });
    if (q.get("dry_run") !== "1") readOnly();
    return { dry_run: true, rows, summary: { rows: rows.length, ok: rows.filter((r) => !r.errors.length).length, errors: rows.filter((r) => r.errors.length).length, units_new: new Set(rows.filter((r) => !r.errors.length).map((r) => r.unit)).size, residents_new: rows.filter((r) => !r.errors.length).length } };
  }
  if (route === "/api/auth/staff" && m === "GET") return { staff: D.staff };
  if (route.startsWith("/api/estates/outbox")) return { entries: [] };
  if (route.endsWith("/audio")) throw new Error("Demo mode: voicing needs the live server with ElevenLabs keys");
  if (route.endsWith("/process")) return { started: true, ai_mode: "live" };
  if (/\/(react|typing|send|voice-note|direct|facetime|group|edit)$/.test(route) || route === "/api/estates/test-send") return { ok: true };
  if (m !== "GET") readOnly();
  throw new Error("Demo has no data for " + route);
}
