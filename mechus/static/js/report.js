(() => {
  "use strict";
  // Resident-facing condition report (/r/<token>): what was found, what it may cost, and a place to respond.
  const token = location.pathname.split("/").filter(Boolean).pop();
  const API_ORIGIN = String((window.MECHUS_RUNTIME || {}).apiOrigin || "").replace(/\/$/, "");
  const apiUrl = (path) => API_ORIGIN && path.startsWith("/") ? API_ORIGIN + path : path;
  const app = document.getElementById("app");
  const CAT = { defect: ["Documented", "blue"], new_damage: ["New damage", "red"], pre_existing: ["Already there at move-in", "blue"], wear_and_tear: ["Normal wear", ""], cleaning: ["Cleaning", "amber"], missing: ["Missing", "red"], resolved: ["Resolved", "green"] };
  const KIND = { move_in: "Move-in", move_out: "Move-out", routine: "Routine", job: "Job check", survey: "Survey" };
  const money = (n) => "$" + Math.round(n || 0).toLocaleString();
  const range = (a, b) => (a || b) ? (a === b ? money(a) : money(a) + "–" + money(b)) : "$0";
  const asset = (kind, name) => apiUrl(`/api/estates/public/${token}/asset/${kind}/${encodeURIComponent(name)}`);
  const date = (ts) => ts ? new Date(ts * 1000).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }) : "";
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  const slug = (s) => "room-" + String(s || "other").toLowerCase().replace(/[^a-z0-9]+/g, "-");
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
  const PATHS = {
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>', clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    zoom: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2M11 8.5v5M8.5 11h5"/>', left: '<path d="m15 6-6 6 6 6"/>', right: '<path d="m9 6 6 6-6 6"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>',
    down: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>', print: '<path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1h-2"/><path d="M7 14h10v6H7z"/>',
    video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>', home: '<path d="M3 11 12 3l9 8"/><path d="M5 10v10h14V10"/>', user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
    cal: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>', doc: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>', shield: '<path d="M12 3 5 6v5c0 4.5 3 8.5 7 10 4-1.5 7-5.5 7-10V6z"/>',
    alert: '<path d="M12 4 2.5 20h19z"/><path d="M12 10v4M12 17h.01"/>',
  };
  function ic(name, size = 16) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", size); s.setAttribute("height", size); s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "1.8"); s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true"); s.setAttribute("class", "ic"); s.innerHTML = PATHS[name] || ""; return s;
  }

  fetch(apiUrl(`/api/estates/public/${token}`), { cache: "no-store" }).then(async (response) => {
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || "Report not found");
    render(data.report);
  }).catch((error) => app.replaceChildren(el("div", { class: "empty" }, el("h2", { text: "This report isn't available" }), el("p", { text: error.message }))));

  function recordPanel(record) {
    const state = record.state || "draft";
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
    return el("div", { class: "card record " + state },
      el("div", { class: "ri" }, ic(state === "finalized" ? "shield" : state === "newer_draft" ? "alert" : "clock", 18)),
      el("div", null,
        el("strong", { text: state === "finalized" ? "Finalized evidence record" : state === "newer_draft" ? "A newer draft exists" : "Draft report" }),
        status.length ? el("div", { class: "meta", text: status.join(" · ") }) : null,
        ...notes.map((note) => el("div", { class: "meta", text: note })),
        record.manifest_sha256 ? el("div", { class: "hash", title: "SHA-256 of the frozen manifest. Download the verification manifest to check it." }, "SHA-256 ", el("code", { text: record.manifest_sha256 })) : null));
  }

  // Lightbox over every evidence photo on the page; arrows / ← → move between them, Esc closes.
  const gallery = [];
  function openGallery(index) {
    let i = index;
    const img = el("img", { alt: "" }), cap = el("div", { class: "cap" }), count = el("span");
    const show = () => { const g = gallery[i]; img.src = g.src; img.alt = g.caption; cap.textContent = g.caption; count.textContent = `${i + 1} of ${gallery.length}`; };
    const move = (d) => { i = (i + d + gallery.length) % gallery.length; show(); };
    const close = () => { box.remove(); document.removeEventListener("keydown", onKey); document.body.style.overflow = ""; opener && opener.focus && opener.focus(); };
    const onKey = (e) => { if (e.key === "Escape") close(); else if (e.key === "ArrowRight") move(1); else if (e.key === "ArrowLeft") move(-1); };
    const opener = document.activeElement;
    const closeBtn = el("button", { class: "x", type: "button", "aria-label": "Close", onclick: close }, ic("x", 18));
    const box = el("div", { class: "lightbox", role: "dialog", "aria-modal": "true", "aria-label": "Evidence photos" },
      el("div", { class: "lt" }, count, el("span", { class: "grow" }), closeBtn),
      el("div", { class: "stage", onclick: (e) => { if (e.target.classList.contains("stage")) close(); } }, img),
      cap,
      gallery.length > 1 ? el("button", { class: "nb p", type: "button", "aria-label": "Previous photo", onclick: () => move(-1) }, ic("left", 20)) : null,
      gallery.length > 1 ? el("button", { class: "nb n", type: "button", "aria-label": "Next photo", onclick: () => move(1) }, ic("right", 20)) : null);
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    document.body.append(box);
    show();
    closeBtn.focus();
  }

  function media(finding, isMoveOut) {
    const what = finding.description || finding.item || "finding";
    const before = finding.before && finding.before.image, after = finding.after && finding.after.image;
    const add = (name, label) => gallery.push({ src: asset("evidence", name), caption: `${finding.room ? finding.room + " · " : ""}${what} (${label})` }) - 1;
    if (before && after) {
      const bi = add(before, "move-in");
      add(after, isMoveOut ? "move-out" : "inspection");
      const box = el("div", { class: "cmp" },
        el("img", { src: asset("evidence", before), alt: `Move-in photo: ${what}`, loading: "lazy", draggable: "false" }),
        el("img", { class: "after", src: asset("evidence", after), alt: `Move-out photo: ${what}`, loading: "lazy", draggable: "false" }),
        el("span", { class: "handle" }), el("span", { class: "lab l", text: "Move-in" }), el("span", { class: "lab r", text: isMoveOut ? "Move-out" : "Now" }));
      const input = el("input", { type: "range", min: "0", max: "100", value: "50", "aria-label": "Slide to compare the move-in and move-out photos" });
      input.oninput = () => box.style.setProperty("--x", input.value + "%");
      box.append(input);
      return el("div", { class: "media" }, box, el("button", { class: "zoom", type: "button", "aria-label": "View photos full screen", onclick: () => openGallery(bi) }, ic("zoom")));
    }
    const one = after || before;
    if (!one) return el("div");
    const idx = add(one, before ? "move-in" : isMoveOut ? "move-out" : "inspection");
    return el("div", { class: "media" }, el("img", { class: "single", src: asset("evidence", one), alt: `Photo: ${what}`, loading: "lazy", onclick: () => openGallery(idx) }),
      el("button", { class: "zoom", type: "button", "aria-label": "View photo full screen", onclick: () => openGallery(idx) }, ic("zoom")));
  }

  const counts = (f) => !!(f.cost || {}).chargeable && (f.responsibility || {}).scope !== "property";

  function render(r) {
    const t = r.totals || {}, p = r.property || {}, occ = r.occupancy || {}, out = r.kind === "move_out";
    const findings = r.findings || [];
    const audioEntry = Object.entries(r.audio || {})[0];
    const responses = r.responses || {};
    const record = r.evidence_record || { state: "draft" };
    const kind = KIND[r.kind] || "Condition";
    document.title = `${kind} report · ${p.name || "Property"} · Tally`;
    gallery.length = 0;
    const pdf = apiUrl(`/api/estates/public/${token}/report.pdf`);
    document.getElementById("barActions").replaceChildren(
      el("button", { class: "btn ghost hide-sm", type: "button", onclick: () => print() }, ic("print"), "Print"),
      el("a", { class: "btn primary", href: pdf, download: true }, ic("down"), record.state === "draft" ? "Draft PDF" : "Download PDF"));

    const charged = findings.filter(counts);
    const notCharged = findings.filter((f) => !counts(f));
    const rooms = (r.rooms || []).map((x) => x.label);
    findings.forEach((f) => { if (f.room && !rooms.includes(f.room)) rooms.push(f.room); });

    // Hero: the money question first for move-out; what the record protects for move-in.
    const progressText = el("div", { style: "font-size:13px" });
    const meter = el("i", { style: "width:0%" });
    const firstOpen = () => charged.find((f) => !responses[f.id]);
    const updateProgress = () => {
      const done = charged.filter((f) => responses[f.id]).length;
      progressText.replaceChildren(el("b", { text: `${done} of ${charged.length}` }), ` charged item${charged.length === 1 ? "" : "s"} answered`);
      meter.style.width = (charged.length ? (done / charged.length) * 100 : 100) + "%";
      startBtn.hidden = !firstOpen();
    };
    const startBtn = el("button", { class: "btn primary", type: "button", style: "align-self:flex-start", onclick: () => { const f = firstOpen(); if (f) { setFilter("charged"); jump("f-" + f.id); } } }, "Go to the next item to answer");
    const [low, high] = charged.reduce(([a, b], f) => [a + (f.cost.low || 0), b + (f.cost.high || 0)], [0, 0]);
    const hero = out ? el("div", { class: "card hero" },
      el("div", null,
        el("div", { class: "k", text: "Estimated repair charges for this unit" }),
        el("div", { class: "big" + (charged.length ? "" : " zero"), text: charged.length ? range(low, high) : "No charges" }),
        el("div", { class: "split" },
          el("span", null, el("b", { text: String(charged.length) }), ` charged item${charged.length === 1 ? "" : "s"}`),
          el("span", null, el("b", { text: String(notCharged.length) }), " not charged (normal wear, or already there at move-in)")),
        el("p", { class: "sub", style: "font-size:12.5px;margin:10px 0 0", text: "Estimates, not a bill. Staff review every item before a final statement is sent." })),
      el("div", { class: "right" },
        charged.length ? [el("div", { class: "k", text: "Your responses" }), progressText, el("div", { class: "meter" }, meter)] : null,
        el("ol", { class: "steps" },
          el("li", null, el("span", { class: "n", text: "1" }), "Look at each charged item and its before/after photos."),
          el("li", null, el("span", { class: "n", text: "2" }), "Acknowledge it, or dispute it and say why."),
          el("li", null, el("span", { class: "n", text: "3" }), "Staff review disputes before anything is final.")),
        charged.length ? startBtn : null))
      : el("div", { class: "card hero" },
        el("div", null,
          el("div", { class: "k", text: "Your move-in record" }),
          el("div", { class: "big", text: `${rooms.length} room${rooms.length === 1 ? "" : "s"} documented` }),
          el("div", { class: "split" }, el("span", null, el("b", { text: String((t.by_category || {}).defect || findings.length) }), " existing issue" + (findings.length === 1 ? "" : "s") + " on record"))),
        el("div", { class: "right" }, el("ol", { class: "steps" },
          el("li", null, el("span", { class: "n", text: "✓" }), "Anything recorded here was already there when you moved in."),
          el("li", null, el("span", { class: "n", text: "✓" }), "At move-out, Tally compares against this record, so you aren't charged for it."),
          el("li", null, el("span", { class: "n", text: "✓" }), "Keep this link. The PDF is your copy of the record."))));

    // Sticky filter + room jump bar.
    let filter = "all";
    const chip = (key, label, n) => el("button", { class: "chip", type: "button", "aria-pressed": String(filter === key), "data-k": key, onclick: () => setFilter(key) }, label, el("span", { class: "n", text: String(n) }));
    const nav = el("nav", { class: "nav", "aria-label": "Report sections" },
      out ? [chip("all", "All", findings.length), chip("charged", "Charged", charged.length), chip("free", "Not charged", notCharged.length), el("span", { class: "sep" })] : null,
      rooms.map((room) => el("a", { href: "#" + slug(room), onclick: (e) => { e.preventDefault(); jump(slug(room)); } }, room || "Other")));
    function setFilter(key) {
      filter = key;
      nav.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.k === key)));
      document.querySelectorAll(".f").forEach((card) => card.classList.toggle("hidden", key === "charged" ? card.dataset.charged !== "1" : key === "free" ? card.dataset.charged === "1" : false));
      document.querySelectorAll(".room").forEach((s) => { s.hidden = key !== "all" && !s.querySelector(".f:not(.hidden)"); });
    }
    function jump(id) { const n = document.getElementById(id); if (n) { n.scrollIntoView({ behavior: "smooth", block: "start" }); n.setAttribute("tabindex", "-1"); n.focus({ preventScroll: true }); } }
    addEventListener("scroll", () => nav.classList.toggle("stuck", nav.getBoundingClientRect().top <= 58), { passive: true });

    const roomSections = rooms.map((room) => {
      const fs = findings.filter((f) => (f.room || "") === (room || ""));
      return el("section", { class: "room", id: slug(room) },
        el("div", { class: "room-head" }, el("h2", { text: room || "Other" }), el("span", { class: "c", text: fs.length ? `${fs.length} item${fs.length === 1 ? "" : "s"}` : "" }),
          ((r.rooms || []).find((x) => x.label === room) || {}).summary ? el("span", { class: "sub", style: "font-size:13px", text: (r.rooms || []).find((x) => x.label === room).summary }) : null),
        fs.length ? fs.map((f) => findingCard(f, responses, out, null, updateProgress))
          : el("div", { class: "clear" }, ic("check"), "Nothing to note in this room."));
    });

    const where = [p.address, p.unit && "Unit " + p.unit, occ.bed_label].filter(Boolean).join(" · ");
    app.replaceChildren(...[
      el("div", { class: "eyebrow", text: `${kind} condition report` }),
      el("h1", { text: p.name || "Condition report" }),
      el("div", { class: "meta-line" },
        where ? el("span", null, ic("home", 14), where) : null,
        (occ.resident || p.tenant) ? el("span", null, ic("user", 14), occ.resident || p.tenant) : null,
        el("span", null, ic("cal", 14), `Prepared ${date(r.processed_at)}`),
        r.baseline ? el("span", null, ic("doc", 14), `Compared with move-in from ${date(r.baseline.processed_at)}`) : null,
        p.landlord ? el("span", { text: "Managed by " + p.landlord }) : null),
      recordPanel(record),
      hero,
      r.summary_text ? el("p", { class: "summary", text: r.summary_text }) : null,
      audioEntry ? el("div", { class: "card player" }, el("span", { class: "l", text: "Listen to the summary" }), el("audio", { controls: true, preload: "none", src: asset("audio", audioEntry[1].file) })) : null,
      nav,
      ...roomSections,
      el("details", { class: "card trail" },
        el("summary", null, ic("shield"), "Evidence trail", el("span", { class: "s", text: `${(r.media || []).length} source file${(r.media || []).length === 1 ? "" : "s"}` }), el("span", { class: "chev" }, ic("right", 14))),
        el("div", { class: "audit" },
          el("p", { text: "Tally keeps the original uploads without changing them. Each SHA-256 fingerprint below identifies the exact stored file." }),
          ...(r.media || []).map((item) => el("div", { class: "item" },
            el("b", { text: item.filename }),
            ` · ${item.kind}${item.captured_at ? " · captured " + item.captured_at : ""} · uploaded ${item.uploaded_at || "unknown"}${item.source === "imessage" ? " · received through iMessage" : ""}`,
            el("br"), el("code", { text: item.sha256 || "Hash unavailable" }))),
          record.version ? el("p", null, el("a", { class: "btn", href: apiUrl(`/api/estates/public/${token}/manifest.json`), download: true }, ic("down"), "Download verification manifest")) : null)),
      (r.warnings || []).length ? el("div", { class: "legal" }, el("strong", { text: "Report limitations" }), ...(r.warnings || []).map((warning) => el("div", { text: "• " + warning }))) : null,
      el("div", { class: "legal" },
        el("strong", { text: "About this record" }),
        el("div", { text: "Automated findings and cost ranges are review aids, not expert or legal conclusions. Financial responsibility requires human review. Acceptance by a court, housing authority, insurer, or other decision-maker depends on applicable law and procedure." })),
      el("p", { class: "note", text: `Report ID ${r.id}. Keep the downloaded PDF, manifest and original files together if you submit this record.` }),
    ].flat(Infinity).filter((node) => node != null && node !== false));
    updateProgress();
  }

  const NAME_KEY = "tally-resident-name";
  const fmtWhen = (ts) => ts ? new Date(ts * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";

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

  function findingCard(finding, responses, isMoveOut, openForm, onChange) {
    const [label, tone] = CAT[finding.category] || [finding.category || "Finding", ""];
    const c = finding.cost || {}, resp = finding.responsibility || {};
    const response = responses[finding.id];
    const isCharged = counts(finding);
    const redraw = (form) => { const next = findingCard(finding, responses, isMoveOut, form, onChange); next.className = card.className; card.replaceWith(next); };
    const respondButton = (kind, text, icon) => el("button", { type: "button", class: "btn" + ((openForm === kind || (!openForm && response && response.response === kind)) ? " on" : ""),
      "aria-expanded": String(openForm === kind), onclick: () => redraw(openForm === kind ? null : kind) }, ic(icon), text);
    const canRespond = isMoveOut && isCharged;
    const summary = response ? el("div", { class: "resp-summary " + (response.response === "dispute" ? "dispute" : "ack") },
      ic(response.response === "dispute" ? "flag" : "check"),
      el("span", { text: `${response.response === "dispute" ? "You disputed this" : "You acknowledged this"}${response.respondent_name ? " (" + response.respondent_name + ")" : ""}${response.at ? " · " + fmtWhen(response.at) : ""}${response.note ? " — “" + response.note + "”" : ""}` })) : null;
    const cost = !isMoveOut ? null : isCharged
      ? el("div", { class: "cost" }, el("b", { text: range(c.low, c.high) }), el("span", { text: "estimated repair" }),
        resp.scope === "shared" && resp.residents > 1 ? el("span", { class: "tag blue", text: `Split between ${resp.residents} residents` }) : null)
      : el("div", { class: "cost" }, el("b", { class: "zero", text: "Not charged" }),
        el("span", { text: resp.scope === "property" ? "covered by the property" : finding.category === "wear_and_tear" ? "normal wear and tear" : finding.category === "pre_existing" ? "it was already there at move-in" : "" }));
    const card = el("article", { class: "card f" + (isCharged && isMoveOut ? " charged" : ""), id: "f-" + finding.id, "data-charged": isCharged ? "1" : "0" },
      media(finding, isMoveOut),
      el("div", { class: "fb" },
        el("div", { class: "tags" },
          el("span", { class: "tag " + tone, text: label }),
          finding.severity ? el("span", { class: "tag", text: finding.severity[0].toUpperCase() + finding.severity.slice(1) }) : null,
          finding.timestamp && finding.timestamp.t != null ? el("span", { class: "tag", title: "Where it appears in the walkthrough video" }, ic("video"), mmss(finding.timestamp.t)) : null,
          finding.review === "confirmed" ? el("span", { class: "tag green" }, ic("check"), "Checked by staff") : el("span", { class: "tag amber" }, ic("clock"), "Staff still reviewing")),
        el("div", { class: "desc", text: finding.description || "No description recorded." }),
        finding.reason ? el("div", { class: "why", text: finding.reason }) : null,
        cost,
        summary,
        canRespond ? el("div", { class: "resp" },
          el("span", { class: "q", text: response ? "Change your response" : "Is this right?" }),
          respondButton("acknowledge", "Acknowledge", "check"), respondButton("dispute", "Dispute", "flag")) : null,
        canRespond && openForm ? responseForm(openForm, finding, (saved) => { responses[finding.id] = saved; redraw(null); onChange && onChange(); }, () => redraw(null)) : null,
        el("div", { class: "fid", text: `Finding ${finding.id || "not recorded"}` })));
    return card;
  }
})();
