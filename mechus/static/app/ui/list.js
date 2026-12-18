// Filters synced to the URL, row selection and the floating bulk-action bar.
import { el, icon, rc } from "../core/dom.js";
import { S } from "../core/state.js";

// Current route query (the part after ? in the hash).
export const query = () => (S.route && S.route.query) || new URLSearchParams();

// Change filters by rewriting the hash; the router re-renders the view with the new query.
export function setQuery(changes) {
  const [path] = (location.hash.slice(1) || "/").split("?");
  const q = new URLSearchParams(query());
  for (const [k, v] of Object.entries(changes)) v ? q.set(k, v) : q.delete(k);
  const s = q.toString();
  location.hash = path + (s ? "?" + s : "");
}

// Rewrite the URL without re-rendering (used for text search, which filters in place).
export function replaceQuery(changes) {
  const [path] = (location.hash.slice(1) || "/").split("?");
  const q = new URLSearchParams(query());
  for (const [k, v] of Object.entries(changes)) v ? q.set(k, v) : q.delete(k);
  const s = q.toString();
  history.replaceState(null, "", location.pathname + location.search + "#" + path + (s ? "?" + s : ""));
  if (S.route) S.route.query = q;
}

// <select> chip for one facet ("All communities", "The Nine", ...).
export function facetSelect(key, allLabel, values, labels = {}) {
  const current = query().get(key) || "";
  if (!values.length && !current) return null;
  const s = el("select", { class: "input chip-select", "aria-label": allLabel },
    el("option", { value: "", text: allLabel }),
    [...new Set([...values, current].filter(Boolean))].map((v) => el("option", { value: v, text: labels[v] || v, selected: v === current ? true : null })));
  s.onchange = () => setQuery({ [key]: s.value });
  return s;
}

export function chips(key, options, allLabel = "All") {
  const current = query().get(key) || "";
  return [["", allLabel], ...options].map(([v, label, n]) => el("button", { class: "chip", type: "button", "aria-pressed": String(current === v), onclick: () => setQuery({ [key]: v }) },
    label, n != null ? el("span", { class: "n", text: String(n) }) : null));
}

export function searchBox(placeholder, onInput) {
  const input = el("input", { class: "input search-inline", type: "search", placeholder, value: query().get("q") || "", "aria-label": placeholder });
  let t = 0;
  input.oninput = () => { clearTimeout(t); t = setTimeout(() => { replaceQuery({ q: input.value.trim() }); onInput(input.value.trim().toLowerCase()); }, 120); };
  return input;
}

export function clearFilters(keys) {
  const active = keys.some((k) => query().get(k));
  return active ? el("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => setQuery(Object.fromEntries(keys.map((k) => [k, ""]))) }, icon("x", 14), "Clear") : null;
}

// A set of selected ids with change notification.
export function selection(onChange) {
  const ids = new Set();
  const api = {
    ids, has: (id) => ids.has(id), get size() { return ids.size; },
    toggle(id, on = !ids.has(id)) { on ? ids.add(id) : ids.delete(id); onChange(); },
    setAll(list, on) { list.forEach((id) => on ? ids.add(id) : ids.delete(id)); onChange(); },
    clear() { ids.clear(); onChange(); },
  };
  return api;
}

export function checkbox(checked, onChange, label) {
  const c = el("input", { type: "checkbox", "aria-label": label });
  c.checked = !!checked;
  c.onclick = (e) => e.stopPropagation();
  c.onchange = () => onChange(c.checked);
  return c;
}

// The bar lives on <body> so it floats over the page; the router removes it on navigation.
export function bulkbar(count, ...controls) {
  let bar = document.getElementById("bulkbar");
  if (!count) { if (bar) bar.remove(); return; }
  if (!bar) { bar = el("div", { class: "bulkbar", id: "bulkbar", role: "toolbar", "aria-label": "Bulk actions" }); document.body.append(bar); }
  rc(bar, el("span", { class: "n", text: `${count} selected` }), ...controls.filter(Boolean));
}
export const removeBulkbar = () => { const bar = document.getElementById("bulkbar"); if (bar) bar.remove(); };
