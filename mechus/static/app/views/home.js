// Home: what needs staff attention right now, then portfolio health.
import { $, el, icon, rc } from "../core/dom.js";
import { KIND, ago, compact, gradFor, initials, range } from "../core/format.js";
import { api, thumbUrl } from "../core/api.js";
import { busy, toast } from "../core/toast.js";
import { S, rerender, store } from "../core/state.js";
import { crumbs, loadProps, pageIntro, propStatus, sampleBtn, WALK } from "../ui/common.js";
import { openUnitDialog } from "../ui/unit-dialog.js";
import { renderNav } from "../ui/nav.js";

export async function viewHome() {
  crumbs(["Home"]);
  const [d] = await Promise.all([api("/api/estates/overview"), loadProps()]);
  const k = d.kpis || {}, q = d.queue || {};
  const review = q.review || [], disputes = q.disputes || [], walks = q.walkthroughs || [], failed = q.failed || [];
  const queueCount = review.length + disputes.length + walks.length + failed.length;
  S.counts = { home: queueCount || "", residents: walks.length || "", reports: review.length || "" };
  renderNav();

  // Stat tiles: label, value, one line of context. Status shows as an icon + words, never colour alone.
  const stat = ({ label, ic, value, sub, href, extra, flag }) => el("a", { class: "stat", href },
    el("div", { class: "stat-top" }, el("span", { class: "stat-ic" }, icon(ic, 15)), el("span", { class: "stat-label", text: label }),
      flag ? el("span", { class: "tag amber stat-flag", title: flag }, icon("alert", 11), el("span", { class: "flag-t", text: flag })) : null),
    el("div", { class: "stat-value" }, value), extra || null, el("div", { class: "stat-sub" }, el("span", { text: sub })));
  const beds = k.beds_total || 0, recorded = k.beds_recorded || 0, toReview = k.items_to_review || 0;
  const pct = beds ? Math.round((recorded / beds) * 100) : 0;
  const stats = el("div", { class: "stats" },
    stat({ label: "Beds on record", ic: "bed", value: [String(recorded), el("small", { text: ` of ${beds}` })],
      sub: beds ? `${pct}% have a move-in baseline` : "Import a roster to get started", href: "#/residents?move_in=not_started",
      extra: el("div", { class: "meter", role: "img", "aria-label": `${recorded} of ${beds} beds have a move-in baseline` }, el("i", { style: { width: pct + "%" } })) }),
    stat({ label: "To review", ic: "doc", value: String(toReview), flag: toReview ? "Needs you" : "",
      sub: toReview ? `${review.length} report${review.length === 1 ? "" : "s"} · ${disputes.length} dispute${disputes.length === 1 ? "" : "s"}` : "Nothing waiting", href: "#/inspections?review=pending" }),
    stat({ label: "Reminders sent", ic: "send", value: String(k.reminders_sent || 0), sub: "walkthrough links, last 30 days", href: "#/residents" }),
    stat({ label: "Est. chargeable", ic: "dollar", value: "$" + compact(k.chargeable_high || 0),
      sub: k.chargeable_low ? range(k.chargeable_low, k.chargeable_high) + " across move-outs" : "from move-out reports", href: "#/inspections?kind=move_out" }));

  // ---- the review queue ----
  const group = (title, ic, rows, more) => rows.length ? el("div", { class: "queue-group" },
    el("div", { class: "queue-title" }, icon(ic, 13), title, el("span", { class: "n", text: String(rows.length) })), rows.slice(0, 6), more && rows.length > 6 ? el("a", { class: "list-row", href: more, style: { color: "var(--muted)", fontSize: "13px" } }, `View all ${rows.length}`) : null) : null;
  const row = (tone, ic, title, sub, ts, href, ...acts) => el(href ? "a" : "div", { class: "list-row", href },
    el("span", { class: "ico " + tone }, icon(ic)), el("div", { class: "grow" }, el("div", { class: "t", text: title }), el("div", { class: "s", text: sub })),
    acts.length ? el("div", { class: "acts" }, acts) : el("span", { class: "when", text: ts ? ago(ts) : "" }));

  const remind = (w) => {
    const b = el("button", { class: "btn btn-secondary btn-sm", type: "button" }, icon("send", 14), "Send link");
    b.onclick = async (e) => {
      e.preventDefault(); busy(b, true, "Sending…");
      try {
        const r = await api("/api/estates/walkthrough-links/bulk", { method: "POST", body: { occupancy_ids: [w.occupancy_id], inspect_mode: w.mode, send_sms: true } });
        const res = (r.results || [])[0] || {};
        if (res.status === "failed") throw new Error(res.error || "The text could not be sent");
        toast(res.status === "skipped" ? `${w.resident_name}: ${res.reason || "skipped"}` : `Walkthrough link texted to ${w.resident_name}`, res.status === "skipped" ? "info" : "ok");
        busy(b, false); b.disabled = true;
      } catch (err) { toast(err.message, "err"); busy(b, false); }
    };
    return b;
  };
  const retry = (f) => {
    const b = el("button", { class: "btn btn-secondary btn-sm", type: "button" }, icon("refresh", 14), "Retry");
    b.onclick = async (e) => {
      e.preventDefault(); busy(b, true, "Retrying…");
      try {
        if (f.outbox_id) await api(`/api/estates/outbox/${f.outbox_id}/retry`, { method: "POST" });
        else await api(`/api/estates/inspections/${f.inspection_id}/process`, { method: "POST" });
        toast("Retrying"); rerender();
      } catch (err) { toast(err.message, "err"); busy(b, false); }
    };
    return b;
  };

  function due(w) {
    if (!w.due) return "";
    const days = Math.round((new Date(w.due + "T12:00:00") - Date.now()) / 86400000);
    const when = new Date(w.due + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });
    const what = w.mode === "move_out" ? "lease ends" : "moves in";
    return days < 0 ? `${what === "lease ends" ? "lease ended" : "moved in"} ${when}` : days === 0 ? `${what} today` : `${what} ${when}`;
  }

  const queue = el("section", { class: "ov-card" },
    el("div", { class: "ov-head" }, el("h2", { text: "Needs your attention" }), el("span", { class: "meta", text: String(queueCount) })),
    queueCount ? [
      group("Reports to review", "doc", review.map((r) => row("amber", "doc",
        r.check ? `${r.resident_name}'s ${KIND[r.kind].toLowerCase()} call needs review` : `${r.pending} finding${r.pending === 1 ? "" : "s"} to review in the ${KIND[r.kind].toLowerCase()} report`,
        r.property, r.ts, r.check ? "#/reports?filter=review" : `#/p/${r.property_id}/report/${r.inspection_id}`)), "#/inspections?review=pending"),
      group("Resident disputes", "flag", disputes.map((x) => row("red", "flag", `${x.respondent_name || "A resident"} disputed: ${x.description || "a finding"}`,
        [x.property, x.identity_status === "verified_imessage" ? "verified by iMessage" : "", x.note ? "“" + x.note + "”" : ""].filter(Boolean).join(" · "), x.ts, `#/p/${x.property_id}/report/${x.inspection_id}`))),
      group("Walkthroughs not done", "clock", walks.map((w) => row(w.state === "no_answer" ? "red" : "", "bed",
        `${w.resident_name}: ${KIND[w.mode].toLowerCase()} ${(WALK[w.state] || [w.state])[0].toLowerCase()}`,
        [w.unit, due(w), w.reminders ? `${w.reminders} reminder${w.reminders === 1 ? "" : "s"} sent` : ""].filter(Boolean).join(" · "), w.ts, null, remind(w),
        el("a", { class: "btn btn-ghost btn-sm", href: `#/p/${w.property_id}/residents` }, "Open"))), "#/residents?move_in=not_started"),
      group("Failed", "alert", failed.map((f) => row("red", "alert", f.text, f.property, f.ts, null, retry(f), el("a", { class: "btn btn-ghost btn-sm", href: `#/p/${f.property_id}` }, "Open")))),
    ] : el("div", { class: "all-clear" }, el("span", { class: "ic" }, icon("check", 20)),
      el("div", null, el("strong", { text: "All clear" }), el("div", { class: "small muted", text: "No reports, disputes or walkthroughs are waiting on you." }))));

  // ---- units ----
  const units = el("section", { class: "ov-card" },
    el("div", { class: "ov-head" }, el("h2", { text: "Units" }), el("span", { class: "meta", text: String(S.props.length) }), el("a", { class: "more", href: "#/units" }, "View all")),
    S.props.length ? S.props.slice(0, 6).map((p) => {
      const l = p.latest, [st, tone] = propStatus(p), t = (l && l.totals) || {};
      const amt = l && l.status === "ready" && l.kind === "move_out" ? range(t.chargeable_low, t.chargeable_high) : "—";
      const thumb = l && l.thumb ? { backgroundImage: `url("${thumbUrl(l.thumb)}")` } : { background: gradFor(p.name) };
      return el("a", { class: "prow", href: `#/p/${p.id}${l && l.status === "ready" ? "/report/" + l.id : ""}` },
        el("div", { class: "thumb", style: thumb }),
        el("div", { style: { minWidth: 0 } }, el("div", { class: "name", text: p.name }), el("div", { class: "addr", text: [p.community, p.building].filter(Boolean).join(" · ") || p.address || "" })),
        el("span", { class: "status " + tone }, el("i"), st),
        el("span", { class: "amt", text: amt, title: "Est. chargeable on the latest move-out" }),
        el("span", { class: "when", text: ago((l && (l.processed_at || l.created_at)) || p.updated_at || p.created_at) }));
    }) : el("div", { class: "empty", style: { padding: "36px 20px" } }, el("strong", { text: "No units yet" }), el("span", { text: "Import your roster, add a unit, or load the sample to see a finished report." }),
      el("div", { class: "row" }, el("a", { class: "btn btn-primary", href: "#/residents?import=1" }, icon("table"), "Import roster"), el("button", { class: "btn btn-secondary", onclick: () => openUnitDialog() }, icon("plus"), "Add unit"), sampleBtn())));

  // ---- activity: one series (messages and updates per day), current day in the accent ----
  let n = store.get("ovRange", "7") === "30" ? 30 : 7;
  const chartWrap = el("div");
  const seg = el("div", { class: "seg", role: "group", "aria-label": "Range", style: { marginLeft: "auto" } });
  const niceMax = (v) => { if (v <= 4) return 4; const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v); };
  function drawChart() {
    rc(seg, [7, 30].map((v) => el("button", { type: "button", "aria-pressed": String(n === v), onclick: () => { n = v; store.set("ovRange", String(v)); drawChart(); } }, v + "d")));
    const days = (d.activity || []).slice(0, n).reverse();
    const dateOf = (x) => new Date(Date.now() - x.day_offset * 86400000);
    const fmt = (x) => dateOf(x).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
    const vals = days.map((x) => x.events || 0);
    const top = niceMax(Math.max(1, ...vals));
    const total = vals.reduce((a, v) => a + v, 0), findings = days.reduce((a, x) => a + (x.findings || 0), 0);
    const tip = el("div", { class: "chart-tip", role: "status", "aria-live": "polite" });
    const show = (i, col) => {
      rc(tip, el("b", { text: String(vals[i]) }), el("span", { text: `${vals[i] === 1 ? "message or update" : "messages & updates"} · ${fmt(days[i])}` }));
      tip.style.left = col.offsetLeft + col.offsetWidth / 2 + "px"; tip.classList.add("on");
    };
    const hide = () => tip.classList.remove("on");
    const plot = el("div", { class: "chart-plot" + (n > 7 ? " dense" : "") },
      el("div", { class: "grid-line", style: { bottom: "100%" } }, el("span", { text: String(top) })),
      el("div", { class: "grid-line", style: { bottom: "50%" } }, el("span", { text: String(top / 2) })),
      el("div", { class: "grid-line base" }, el("span", { text: "0" })),
      days.map((x, i) => {
        const col = el("div", { class: "col" + (x.day_offset === 0 ? " today" : ""), tabindex: "0", "aria-label": `${fmt(x)}: ${vals[i]} messages and updates` },
          el("div", { class: "bar3", style: { height: vals[i] ? Math.max(2, (vals[i] / top) * 100) + "%" : "0" } }));
        col.onpointerenter = () => show(i, col); col.onfocus = () => show(i, col);
        col.onpointerleave = hide; col.onblur = hide;
        return col;
      }), tip);
    rc(chartWrap,
      el("div", { class: "chart-sum" },
        el("div", null, el("b", { text: String(total) }), "messages & updates"),
        el("div", null, el("b", { text: String(findings) }), "findings in new reports")),
      plot,
      el("div", { class: "chart-x" + (n > 7 ? " dense" : "") }, days.map((x, i) => el("span", { text: n === 7 ? dateOf(x).toLocaleDateString([], { weekday: "short" }) : (i % 5 === 4 || i === days.length - 1 ? dateOf(x).toLocaleDateString([], { month: "numeric", day: "numeric" }) : "") }))),
      el("table", { class: "sr-only" }, el("caption", { text: `Messages and updates per day, last ${n} days` }),
        el("thead", null, el("tr", null, el("th", { text: "Day" }), el("th", { text: "Messages and updates" }))),
        el("tbody", null, days.map((x, i) => el("tr", null, el("td", { text: fmt(x) }), el("td", { text: String(vals[i]) }))))));
  }
  drawChart();
  const activity = el("section", { class: "ov-card" }, el("div", { class: "ov-head" }, el("h2", { text: "Activity" }), seg), chartWrap);

  const msgs = d.messages || [];
  const messages = msgs.length ? el("section", { class: "ov-card" },
    el("div", { class: "ov-head" }, el("h2", { text: "iMessage activity" }), d.today_messages ? el("span", { class: "meta", text: `${d.today_messages} today` }) : null),
    msgs.slice(0, 4).map((m) => {
      const who = m.actor && !/^\+?\d/.test(m.actor) ? m.actor : (m.role === "landlord" ? "Manager" : "Resident");
      return el("a", { class: "msgrow", href: `#/p/${m.property_id}/messages` }, el("span", { class: "av", style: { background: gradFor(who) }, text: initials(who) }),
        el("div", { style: { minWidth: 0 } }, el("div", { class: "top2" }, el("span", { text: who }), el("em", { text: m.property }), el("span", { class: "when", text: ago(m.ts) })),
          el("div", { class: "txt", text: m.text || "Sent a photo" })));
    })) : null;

  const hello = S.me && S.me.name ? `Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 18 ? "afternoon" : "evening"}, ${S.me.name.split(" ")[0]}` : "Home";
  rc($("view"),
    pageIntro(hello, el("p", { class: "lede", text: queueCount ? `${queueCount} thing${queueCount === 1 ? "" : "s"} need${queueCount === 1 ? "s" : ""} you. Nothing reaches a resident until you review it.` : "Everything is up to date." })),
    stats,
    el("div", { class: "home-grid" }, el("div", { class: "home-col" }, queue, units), el("div", { class: "home-col" }, activity, messages)));
}
