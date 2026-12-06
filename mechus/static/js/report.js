(() => {
  "use strict";
  const token = location.pathname.split("/").filter(Boolean).pop();
  const API_ORIGIN = String((window.MECHUS_RUNTIME || {}).apiOrigin || "").replace(/\/$/, "");
  const apiUrl = (path) => API_ORIGIN && path.startsWith("/") ? API_ORIGIN + path : path;
  const app = document.getElementById("app");
  const CAT = { defect: ["Documented", "blue"], new_damage: ["New damage", "red"], pre_existing: ["Pre-existing", "blue"], wear_and_tear: ["Normal wear", ""], cleaning: ["Cleaning", "amber"], missing: ["Missing", "red"], resolved: ["Resolved", "green"] };
  const KIND = { move_in: "Move-in", move_out: "Move-out", routine: "Routine", job: "Job check", survey: "Survey" };
  const money = (n) => "$" + Math.round(n || 0).toLocaleString();
  const range = (a, b) => (a || b) ? (a === b ? money(a) : money(a) + "–" + money(b)) : "$0";
  const asset = (kind, name) => apiUrl(`/api/estates/public/${token}/asset/${kind}/${encodeURIComponent(name)}`);
  const date = (ts) => ts ? new Date(ts * 1000).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }) : "";
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  }

  fetch(apiUrl(`/api/estates/public/${token}`), { cache: "no-store" }).then(async (response) => {
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || "Report not found");
    render(data.report);
  }).catch((error) => app.replaceChildren(el("div", { class: "empty", text: error.message })));

  function recordPanel(record) {
    const state = record.state || "draft";
    const labels = { draft: "Draft", finalized: "Finalized", newer_draft: "Changed after finalization" };
    const details = [];
    if (record.version) details.push(`Evidence record v${record.version}`);
    if (record.manifest_sha256) details.push(`SHA-256 ${record.manifest_sha256}`);
    if ((record.integrity || {}).status === "verified") details.push(`${record.integrity.files_checked || 0} files verified`);
    if (record.signing === "unsigned" && state !== "draft") details.push("operator signature not configured");
    if (record.responses_after_finalization) details.push(`${record.responses_after_finalization} resident response(s) received after finalization — included as an addendum in the PDF`);
    return el("div", { class: "record" },
      el("div", null,
        el("strong", { text: state === "finalized" ? "Finalized evidence record" : state === "newer_draft" ? "A newer draft exists" : "Draft report" }),
        el("div", { class: "meta", text: details.join(" · ") || "This report has not yet been finalized by a records custodian." })),
      el("span", { class: "state " + state, text: labels[state] || state }));
  }

  function render(r) {
    const t = r.totals || {}, p = r.property || {}, out = r.kind === "move_out";
    const audioEntry = Object.entries(r.audio || {})[0];
    const responses = r.responses || {};
    const record = r.evidence_record || { state: "draft" };
    document.title = `${KIND[r.kind] || "Condition"} report · ${p.name || "Property"}`;
    const tile = (label, value) => el("div", { class: "tile" }, el("div", { class: "l", text: label }), el("div", { class: "v", text: value }));
    const roomSections = (r.rooms || []).map((room) => {
      const findings = (r.findings || []).filter((finding) => finding.room === room.label);
      return [
        el("h2", { text: room.label || "Area" }),
        room.summary ? el("p", { class: "sub", text: room.summary }) : null,
        findings.length ? findings.map((finding) => findingCard(r, finding, responses, out))
          : el("div", { class: "coverage" }, el("strong", { text: "No included findings" }), el("div", { class: "sub", text: "No damage finding was included for this documented area." })),
      ];
    }).flat();
    const toolbar = el("div", { class: "toolbar" },
      el("a", { class: "primary", href: apiUrl(`/api/estates/public/${token}/report.pdf`), download: true, text: record.state === "draft" ? "Download draft PDF" : "Download evidence PDF" }),
      record.version ? el("a", { href: apiUrl(`/api/estates/public/${token}/manifest.json`), download: true, text: "Download verification manifest" }) : null,
      el("button", { onclick: () => print() }, "Print this page"));
    app.replaceChildren(
      el("div", { class: "brand" }, el("i", null, el("svg", null)), "Tally"),
      el("h1", { text: `${KIND[r.kind] || "Condition"} condition report` }),
      el("div", { class: "sub", text: [p.name, p.address, p.unit && "Unit " + p.unit].filter(Boolean).join(" · ") }),
      el("div", { class: "sub", text: `Prepared ${date(r.processed_at)}${r.baseline ? " · compared with move-in evidence from " + date(r.baseline.processed_at) : ""}${p.landlord ? " · Property manager " + p.landlord : ""}${p.tenant ? " · Resident " + p.tenant : ""}` }),
      recordPanel(record),
      el("div", { class: "tiles" },
        out ? tile("New issues", String(t.new_issues || 0)) : tile("Documented issues", String((t.by_category || {}).defect || 0)),
        out ? tile("Estimated range", range(t.chargeable_low, t.chargeable_high)) : tile("Reviewed", t.pending_review ? "No" : "Yes"),
        tile("Areas covered", String((r.rooms || []).length)),
        tile("Source files", String((r.media || []).length))),
      r.summary_text ? el("p", { class: "summary", text: r.summary_text }) : null,
      audioEntry ? el("audio", { controls: true, src: asset("audio", audioEntry[1].file) }) : null,
      toolbar,
      ...roomSections,
      el("h2", { text: "Evidence trail" }),
      el("div", { class: "audit" },
        el("div", { text: "Tally stores original uploads without modifying them. SHA-256 identifiers below identify the exact stored bytes." }),
        ...(r.media || []).map((item) => el("div", { style: "margin-top:10px" },
          el("b", { text: item.filename }),
          ` · ${item.kind}${item.captured_at ? " · captured " + item.captured_at : ""} · uploaded ${item.uploaded_at || "unknown"}${item.source === "imessage" ? " · received through iMessage" : ""}`,
          el("br"), el("code", { text: item.sha256 || "Hash unavailable" })))),
      (r.warnings || []).length ? el("div", { class: "legal" }, el("strong", { text: "Report limitations" }), ...(r.warnings || []).map((warning) => el("div", { text: "• " + warning }))) : null,
      el("div", { class: "legal" },
        el("strong", { text: "Record notice" }),
        el("div", { text: "Automated findings and cost ranges are review aids, not expert or legal conclusions. Financial responsibility requires human review. Acceptance by a court, housing authority, insurer, or other decision-maker depends on applicable law and procedure." })),
      el("p", { class: "note", text: `Report ID ${r.id}. Retain the downloaded PDF, manifest, and original files together when submitting this record.` }));
  }

  function findingCard(report, finding, responses, isMoveOut) {
    const [label, tone] = CAT[finding.category] || [finding.category || "Finding", ""];
    const images = el("div", { class: "imgs" });
    if (finding.before && finding.before.image) images.append(el("div", { class: "cap", text: "Move-in evidence" }), el("img", { src: asset("evidence", finding.before.image), alt: `Move-in evidence for ${finding.item || "finding"}`, loading: "lazy" }));
    if (finding.after && finding.after.image) images.append(el("div", { class: "cap", text: isMoveOut ? "Move-out evidence" : "Inspection evidence" }), el("img", { src: asset("evidence", finding.after.image), alt: `Inspection evidence for ${finding.item || "finding"}`, loading: "lazy" }));
    const response = responses[finding.id];
    const respond = (kind, text) => el("button", { class: response && response.response === kind ? "on" : "", onclick: async () => {
      const respondentName = (prompt("Your full name (recorded with this response):") || "").trim();
      if (!respondentName) return;
      if (!confirm("I confirm I am the resident or an authorized representative submitting this response.")) return;
      const note = kind === "dispute" ? (prompt("Explain what you dispute. Include dates or supporting details when possible:") || "").trim() : "";
      if (kind === "dispute" && !note) return;
      const result = await fetch(apiUrl(`/api/estates/public/${token}/response`), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ finding_id: finding.id, response: kind, note, respondent_name: respondentName, accepted: true }),
      });
      const payload = await result.json().catch(() => ({}));
      if (!result.ok) return alert(payload.error || "The response could not be saved.");
      responses[finding.id] = payload.response;
      render(report);
    } }, text);
    const timestamp = finding.timestamp && finding.timestamp.t != null
      ? `Video ${Math.floor(finding.timestamp.t / 60)}:${String(Math.floor(finding.timestamp.t % 60)).padStart(2, "0")}` : null;
    return el("div", { class: "f" }, images, el("div", { class: "fb" },
      el("div", { class: "tags" },
        el("span", { class: "tag " + tone, text: label }),
        el("span", { class: "tag", text: finding.severity || "unspecified" }),
        timestamp ? el("span", { class: "tag", text: timestamp }) : null,
        finding.review === "confirmed" ? el("span", { class: "tag green", text: "Human confirmed" }) : el("span", { class: "tag amber", text: "Review pending" })),
      el("div", { class: "fid", text: `Finding ID ${finding.id || "not recorded"}` }),
      el("div", { text: finding.description || "No description recorded." }),
      finding.reason ? el("div", { class: "sub", style: "font-size:12.5px", text: finding.reason }) : null,
      el("div", { class: "cost", text: (finding.cost || {}).chargeable ? `Estimated ${range(finding.cost.low, finding.cost.high)} · ${(finding.cost || {}).basis || "basis not recorded"}` : "Not marked chargeable" }),
      isMoveOut && (finding.cost || {}).chargeable ? el("div", { class: "resp" },
        el("span", { class: "sub", style: "font-size:12px", text: "Resident response:" }),
        respond("acknowledge", "Acknowledge"), respond("dispute", "Dispute"),
        response ? el("span", { class: "sub", style: "font-size:12px", text: `${response.respondent_name || "Resident"}: ${response.response}${response.note ? " — “" + response.note + "”" : ""}` }) : null) : null));
  }
})();
