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
    const status = [];
    if (record.version) status.push(`Version ${record.version}`);
    if (record.custodian_name) status.push(`signed off by ${record.custodian_name}`);
    if (record.finalized_at) status.push(new Date(record.finalized_at).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }));
    if ((record.integrity || {}).status === "verified") status.push(`${record.integrity.files_checked || 0} files verified`);
    if (record.signing === "unsigned" && state !== "draft") status.push("not signed by the operator");
    const notes = [];
    if (state === "draft") notes.push("This report has not been finalized yet and may still change.");
    if (state === "newer_draft") notes.push(`The property manager changed this report after version ${record.version} was finalized. Downloads still show version ${record.version}.`);
    if (record.responses_after_finalization) notes.push(`${record.responses_after_finalization} resident response${record.responses_after_finalization === 1 ? "" : "s"} received after finalization ${record.responses_after_finalization === 1 ? "is" : "are"} included as an addendum in the PDF.`);
    return el("div", { class: "record" },
      el("div", null,
        el("strong", { text: state === "finalized" ? "Finalized evidence record" : state === "newer_draft" ? "A newer draft exists" : "Draft report" }),
        status.length ? el("div", { class: "meta", text: status.join(" · ") }) : null,
        record.manifest_sha256 ? el("div", { class: "hash", title: "SHA-256 of the frozen manifest. Download the verification manifest to check it." }, "SHA-256 ", el("code", { text: record.manifest_sha256 })) : null,
        ...notes.map((note) => el("div", { class: "meta", text: note }))),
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
    }).flat(Infinity);
    const toolbar = el("div", { class: "toolbar" },
      el("a", { class: "primary", href: apiUrl(`/api/estates/public/${token}/report.pdf`), download: true, text: record.state === "draft" ? "Download draft PDF" : "Download evidence PDF" }),
      record.version ? el("a", { href: apiUrl(`/api/estates/public/${token}/manifest.json`), download: true, text: "Download verification manifest" }) : null,
      el("button", { onclick: () => print() }, "Print this page"));
    app.replaceChildren(...[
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
      el("p", { class: "note", text: `Report ID ${r.id}. Retain the downloaded PDF, manifest, and original files together when submitting this record.` }),
    ].flat(Infinity).filter((node) => node != null && node !== false));
  }

  const NAME_KEY = "tally-resident-name";
  const fmtWhen = (ts) => ts ? new Date(ts * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";

  function zoom(src, alt) {
    const box = el("div", { class: "lightbox", role: "dialog", "aria-label": alt, onclick: () => box.remove() }, el("img", { src, alt }));
    const onKey = (event) => { if (event.key === "Escape") { box.remove(); document.removeEventListener("keydown", onKey); } };
    document.addEventListener("keydown", onKey);
    document.body.append(box);
  }

  function figure(caption, src, alt) {
    return el("figure", null, el("img", { src, alt, loading: "lazy", onclick: () => zoom(src, alt) }), el("figcaption", { text: caption }));
  }

  function responseForm(kind, finding, onDone, onCancel) {
    const dispute = kind === "dispute";
    let challenge = null;
    let saved = "";
    try { saved = localStorage.getItem(NAME_KEY) || ""; } catch { /* private mode */ }
    const name = el("input", { type: "text", maxlength: "120", autocomplete: "name", value: saved, required: true });
    const note = el("textarea", { maxlength: "500", required: dispute || null,
      placeholder: dispute ? "What do you disagree with? Include dates, anything you reported earlier, or photos you can share." : "Anything to add? (optional)" });
    const attest = el("input", { type: "checkbox", required: true });
    const code = el("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6", pattern: "[0-9]{6}", placeholder: "6-digit code" });
    const codeStatus = el("div", { class: "sub" });
    const codeRow = el("label", null, "iMessage verification code", code, codeStatus);
    codeRow.hidden = true;
    const error = el("div", { class: "err", role: "alert" });
    const submit = el("button", { class: "primary", type: "submit", text: dispute ? "Send verification code" : "Acknowledge" });
    const form = el("form", { class: "rform", novalidate: true },
      el("strong", { text: dispute ? "Dispute this item" : "Acknowledge this item" }),
      el("label", null, "Your full name", name),
      el("label", null, dispute ? "Your explanation" : "Note", note),
      el("label", { class: "check" }, attest, el("span", { text: "I am the resident or an authorized representative submitting this response." })),
      codeRow,
      error,
      el("div", { class: "actions" }, submit, el("button", { type: "button", text: "Cancel", onclick: onCancel })));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const respondent = name.value.trim(), text = note.value.trim();
      if (respondent.length < 2) { error.textContent = "Enter your full name."; return name.focus(); }
      if (dispute && !text) { error.textContent = "Explain what you are disputing."; return note.focus(); }
      if (!attest.checked) { error.textContent = "Please confirm you are the resident or their representative."; return attest.focus(); }
      if (dispute && challenge && !/^\d{6}$/.test(code.value.trim())) { error.textContent = "Enter the six-digit code sent by iMessage."; return code.focus(); }
      error.textContent = "";
      submit.disabled = true; submit.textContent = dispute && !challenge ? "Sending…" : "Saving…";
      try {
        if (dispute && !challenge) {
          const started = await fetch(apiUrl(`/api/estates/public/${token}/response-verification`), {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ finding_id: finding.id }),
          });
          const startedPayload = await started.json().catch(() => ({}));
          if (!started.ok) throw new Error(startedPayload.error || "The verification message could not be sent.");
          challenge = startedPayload.verification;
          codeRow.hidden = false;
          codeStatus.textContent = `Sent to ${challenge.destination}. The code expires in ${Math.round(challenge.expires_in / 60)} minutes.`;
          submit.disabled = false; submit.textContent = "Verify and submit dispute";
          return code.focus();
        }
        const result = await fetch(apiUrl(`/api/estates/public/${token}/response`), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ finding_id: finding.id, response: kind, note: text, respondent_name: respondent, accepted: true,
            verification: challenge ? { challenge_id: challenge.challenge_id, code: code.value.trim() } : undefined }),
        });
        const payload = await result.json().catch(() => ({}));
        if (result.status === 429) throw new Error("Too many attempts. Please wait a minute and try again.");
        if (!result.ok) throw new Error(payload.error || "Your response could not be saved. Please try again.");
        try { localStorage.setItem(NAME_KEY, respondent); } catch { /* private mode */ }
        onDone(payload.response);
      } catch (err) {
        error.textContent = err.message;
        submit.disabled = false; submit.textContent = dispute ? (challenge ? "Verify and submit dispute" : "Send verification code") : "Acknowledge";
      }
    });
    setTimeout(() => (name.value ? note : name).focus(), 0);
    return form;
  }

  function findingCard(report, finding, responses, isMoveOut, openForm = null) {
    const [label, tone] = CAT[finding.category] || [finding.category || "Finding", ""];
    const what = finding.item || "finding";
    const images = el("div", { class: "imgs" });
    if (finding.before && finding.before.image) images.append(figure("Move-in evidence", asset("evidence", finding.before.image), `Move-in evidence for ${what}`));
    if (finding.after && finding.after.image) images.append(figure(isMoveOut ? "Move-out evidence" : "Inspection evidence", asset("evidence", finding.after.image), `Inspection evidence for ${what}`));
    const response = responses[finding.id];
    const redraw = (form) => card.replaceWith(findingCard(report, finding, responses, isMoveOut, form));
    const respondButton = (kind, text) => el("button", { type: "button", class: (openForm === kind || (!openForm && response && response.response === kind)) ? "on" : "",
      "aria-expanded": String(openForm === kind), onclick: () => redraw(openForm === kind ? null : kind) }, text);
    const timestamp = finding.timestamp && finding.timestamp.t != null
      ? `Video ${Math.floor(finding.timestamp.t / 60)}:${String(Math.floor(finding.timestamp.t % 60)).padStart(2, "0")}` : null;
    const canRespond = isMoveOut && (finding.cost || {}).chargeable;
    const summary = response ? el("div", { class: "resp-summary", text:
      `${response.response === "dispute" ? "Disputed" : "Acknowledged"} by ${response.respondent_name || "the resident"}${response.at ? " · " + fmtWhen(response.at) : ""}${response.note ? " — “" + response.note + "”" : ""}` }) : null;
    const card = el("div", { class: "f" }, images.children.length ? images : el("div"), el("div", { class: "fb" },
      el("div", { class: "tags" },
        el("span", { class: "tag " + tone, text: label }),
        el("span", { class: "tag", text: finding.severity || "unspecified" }),
        timestamp ? el("span", { class: "tag", text: timestamp }) : null,
        finding.review === "confirmed" ? el("span", { class: "tag green", text: "Human confirmed" }) : el("span", { class: "tag amber", text: "Review pending" })),
      el("div", { class: "fid", text: `Finding ID ${finding.id || "not recorded"}` }),
      el("div", { text: finding.description || "No description recorded." }),
      finding.reason ? el("div", { class: "sub", style: "font-size:12.5px", text: finding.reason }) : null,
      el("div", { class: "cost", text: (finding.cost || {}).chargeable ? `Estimated ${range(finding.cost.low, finding.cost.high)} · ${(finding.cost || {}).basis || "basis not recorded"}` : "Not marked chargeable" }),
      summary,
      canRespond ? el("div", { class: "resp" },
        el("span", { class: "sub", style: "font-size:12px", text: response ? "Change your response:" : "Your response:" }),
        respondButton("acknowledge", "Acknowledge"), respondButton("dispute", "Dispute")) : null,
      canRespond && openForm ? responseForm(openForm, finding, (saved) => { responses[finding.id] = saved; redraw(null); }, () => redraw(null)) : null));
    return card;
  }
})();
