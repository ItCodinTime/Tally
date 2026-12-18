// "New unit" / "Edit unit" dialog. The form markup lives in the page shell (#dlgProperty).
import { $ } from "../core/dom.js";
import { api } from "../core/api.js";
import { busy, toast } from "../core/toast.js";
import { rerender } from "../core/state.js";
import { loadProps } from "./common.js";

export function openUnitDialog(existing) {
  const f = $("propForm");
  f.reset(); $("propErr").textContent = "";
  $("propTitle").textContent = existing ? "Edit unit" : "New unit";
  $("propSave").textContent = existing ? "Save unit" : "Add unit";
  $("propResident").hidden = !!existing;
  if (existing) {
    f.name.value = existing.name || ""; f.kind.value = existing.kind || "student_housing"; f.address.value = existing.address || ""; f.community.value = existing.community || ""; f.building.value = existing.building || ""; f.unit.value = existing.unit || "";
    f.landlord_name.value = (existing.landlord || {}).name || ""; f.landlord_phone.value = (existing.landlord || {}).phone || "";
  }
  f.dataset.pid = existing ? existing.id : "";
  $("dlgProperty").showModal();
  setTimeout(() => f.name.focus(), 50);
}

export function bindUnitDialog() {
  $("propForm").addEventListener("submit", async (e) => {
    if (e.submitter && e.submitter.value === "cancel") return;
    e.preventDefault();
    const f = e.target;
    const pid = f.dataset.pid;
    const body = {
      name: f.name.value.trim(), kind: f.kind.value, address: f.address.value.trim(), community: f.community.value.trim(), building: f.building.value.trim(), unit: f.unit.value.trim(),
      landlord: { name: f.landlord_name.value.trim(), phone: f.landlord_phone.value.trim() },
    };
    // A new unit can carry its first resident; edits manage residents from the unit page.
    if (!pid && (f.tenant_name.value.trim() || f.tenant_phone.value.trim())) {
      body.tenant = { name: f.tenant_name.value.trim(), phone: f.tenant_phone.value.trim(), language: f.tenant_language.value };
    }
    if (!body.name) { $("propErr").textContent = "Give the unit a name."; return; }
    busy($("propSave"), true, "Saving…");
    try {
      const d = pid ? await api(`/api/estates/properties/${pid}`, { method: "PATCH", body }) : await api("/api/estates/properties", { method: "POST", body });
      $("dlgProperty").close();
      toast(pid ? "Saved" : `${d.property.name} added`);
      await loadProps();
      if (location.hash === `#/p/${d.property.id}` || pid) rerender(); else location.hash = `#/p/${d.property.id}`;
    } catch (err) { $("propErr").textContent = err.message; }
    finally { busy($("propSave"), false); }
  });
}
