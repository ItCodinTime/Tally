import { $, el, rc } from "./dom.js";

export function toast(text, kind = "ok") {
  const t = el("div", { class: "toast " + kind, role: kind === "err" ? "alert" : "status" }, el("span", { class: "d" }), el("span", { text }));
  $("toasts").append(t);
  setTimeout(() => { t.style.opacity = "0"; t.style.transition = "opacity .2s"; setTimeout(() => t.remove(), 220); }, kind === "err" ? 6000 : 3800);
}

// Show a spinner in a button while an action runs; restores the original label after.
export function busy(btn, on, label) {
  if (on) { btn.disabled = true; btn.dataset.html = btn.innerHTML; rc(btn, el("span", { class: "spin" }), label || ""); }
  else { btn.disabled = false; if (btn.dataset.html != null) btn.innerHTML = btn.dataset.html; }
}

export async function copyText(text, okMessage) {
  try { await navigator.clipboard.writeText(text); toast(okMessage || "Copied"); return true; }
  catch { prompt("Copy this:", text); return false; }
}
