"""Bulk walkthrough reminders and bulk finding review."""
import pytest

from mechus.estates import costs, store


@pytest.fixture
def client(monkeypatch, tmp_path):
    from mechus import api_server, chert_client
    from mechus.estates import sms as sms_module

    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    monkeypatch.setenv("MECHUS_NOTES_DIR", str(tmp_path / "notes"))
    monkeypatch.setenv("MECHUS_OUTBOX_WORKER", "0")
    monkeypatch.setenv("LIVEKIT_URL", "wss://livekit.example")
    monkeypatch.setenv("LIVEKIT_API_KEY", "key")
    monkeypatch.setenv("LIVEKIT_API_SECRET", "secret")
    (tmp_path / "notes").mkdir()
    monkeypatch.setattr(api_server, "_API_KEY", None)
    monkeypatch.setattr(chert_client, "livekit_sdk_available_reason", lambda: (True, "ok"))
    monkeypatch.setattr(sms_module, "configured", lambda: True)
    texted = []

    def send(phone, body):
        if phone.endswith("9999"):
            raise sms_module.SmsDeliveryError("carrier rejected the number")
        texted.append((phone, body))
        return {"provider": "twilio", "message_id": f"SM{len(texted)}", "status": "queued", "to": phone}

    monkeypatch.setattr(sms_module, "send", send)
    return api_server.app.test_client(), texted


def _unit_with(names_phones):
    pid = store.create_property({"name": "4B", "community": "The Nine"})["id"]
    out = []
    for name, phone in names_phones:
        rid = store.create_resident(pid, {"name": name, "phone": phone})["id"]
        out.append(store.create_occupancy(pid, {"resident_id": rid})["id"])
    return pid, out


def test_bulk_links_text_each_resident_once(client):
    c, texted = client
    pid, (ana, ben) = _unit_with([("Ana", "+15551230001"), ("Ben", "+15551230002")])
    body = {"occupancy_ids": [ana, ben, ana], "inspect_mode": "move_in", "send_sms": True}
    r = c.post("/api/estates/walkthrough-links/bulk", json=body).get_json()
    assert r["sent"] == 2 and r["skipped"] == 0 and r["failed"] == 0
    assert [x["status"] for x in r["results"]] == ["sent", "sent"]
    assert {p for p, _ in texted} == {"+15551230001", "+15551230002"}
    assert all("/walkthrough/" in b and b.startswith("Hi ") for _, b in texted)

    # A double click (or a second staff member) does not text anyone again...
    again = c.post("/api/estates/walkthrough-links/bulk", json=body).get_json()
    assert again["sent"] == 0 and again["skipped"] == 2
    assert {x["code"] for x in again["results"]} == {"recently_sent"}
    assert len(texted) == 2
    # ...a different walkthrough is a different reminder...
    out = c.post("/api/estates/walkthrough-links/bulk", json={**body, "inspect_mode": "move_out"}).get_json()
    assert out["sent"] == 2
    # ...and force sends anyway.
    forced = c.post("/api/estates/walkthrough-links/bulk", json={**body, "force": True}).get_json()
    assert forced["sent"] == 2 and len(texted) == 6

    # The residents list counts the reminders.
    rows = c.get("/api/estates/residents").get_json()["residents"]
    assert {r["reminders"]["count"] for r in rows} == {3}


def test_bulk_links_skip_recorded_ended_and_report_failures(client):
    c, texted = client
    pid, (ana, ben, bad) = _unit_with([("Ana", "+15551230001"), ("Ben", "+15551230002"), ("Cy", "+15551239999")])
    store.patch_occupancy(ben, {"status": "ended"})
    iid = store.create_inspection(pid, {"kind": "move_in", "occupancy_id": ana})["id"]
    store.update_inspection(iid, lambda i: i.update(status="ready", findings=[], totals=costs.totals([])))
    r = c.post("/api/estates/walkthrough-links/bulk",
               json={"occupancy_ids": [ana, ben, bad, "o_missing123"], "inspect_mode": "move_in"}).get_json()
    by = {x["occupancy_id"]: x for x in r["results"]}
    assert by[ana]["status"] == "skipped" and by[ana]["code"] == "already_recorded"
    assert by[ben]["status"] == "skipped" and by[ben]["code"] == "not_current"
    assert by[bad]["status"] == "failed" and "carrier rejected" in by[bad]["error"]
    assert by["o_missing123"]["status"] == "failed"
    assert texted == [] and r["failed"] == 2 and r["skipped"] == 2
    # A failed text does not block a retry.
    retry = c.post("/api/estates/walkthrough-links/bulk", json={"occupancy_ids": [bad], "inspect_mode": "move_in"}).get_json()
    assert retry["failed"] == 1 and retry["results"][0]["status"] == "failed"


def test_bulk_links_validate_input(client):
    c, _ = client
    assert c.post("/api/estates/walkthrough-links/bulk", json={"occupancy_ids": []}).status_code == 400
    assert c.post("/api/estates/walkthrough-links/bulk", json={"occupancy_ids": ["x"], "inspect_mode": "routine"}).status_code == 400
    assert c.post("/api/estates/walkthrough-links/bulk", json={"occupancy_ids": "o_abc"}).status_code == 400


def test_bulk_links_need_sms_configured(client, monkeypatch):
    from mechus.estates import sms as sms_module

    c, _ = client
    _, (ana,) = _unit_with([("Ana", "+15551230001")])
    monkeypatch.setattr(sms_module, "configured", lambda: False)
    r = c.post("/api/estates/walkthrough-links/bulk", json={"occupancy_ids": [ana]})
    assert r.status_code == 502 and "TWILIO" in r.get_json()["error"]
    created = c.post("/api/estates/walkthrough-links/bulk", json={"occupancy_ids": [ana], "send_sms": False}).get_json()
    assert created["results"][0]["status"] == "created" and "/walkthrough/" in created["results"][0]["url"]


def _ready_with_findings(n):
    pid, (ana,) = _unit_with([("Ana", "+15551230001")])
    findings = [{"id": f"f{i}", "category": "new_damage", "description": f"hole {i}", "severity": "moderate", "review": "pending"}
                for i in range(n)]
    for f in findings:
        f["cost"] = costs.estimate(f)
    iid = store.create_inspection(pid, {"kind": "move_out", "occupancy_id": ana})["id"]
    store.update_inspection(iid, lambda i: i.update(status="ready", findings=findings, totals=costs.totals(findings)))
    return iid


def test_bulk_review_confirms_and_dismisses(client):
    c, _ = client
    iid = _ready_with_findings(3)
    r = c.patch(f"/api/estates/inspections/{iid}/findings", json={"finding_ids": ["f0", "f1"], "review": "confirmed"})
    assert r.status_code == 200 and r.get_json()["updated"] == 2
    insp = r.get_json()["inspection"]
    assert [f["review"] for f in insp["findings"]] == ["confirmed", "confirmed", "pending"]
    assert insp["totals"]["pending_review"] == 1 and insp["reviewed"] is False
    assert all(f.get("reviewed_at") for f in insp["findings"][:2])
    done = c.patch(f"/api/estates/inspections/{iid}/findings", json={"finding_ids": ["f2"], "review": "dismissed"}).get_json()
    assert done["inspection"]["reviewed"] is True


def test_bulk_review_is_all_or_nothing_and_review_only(client):
    c, _ = client
    iid = _ready_with_findings(2)
    bad = c.patch(f"/api/estates/inspections/{iid}/findings", json={"finding_ids": ["f0", "nope"], "review": "confirmed"})
    assert bad.status_code == 400 and "nope" in bad.get_json()["error"]
    assert all(f["review"] == "pending" for f in store.get_inspection(iid)["findings"])
    assert c.patch(f"/api/estates/inspections/{iid}/findings", json={"finding_ids": ["f0"], "review": "maybe"}).status_code == 400
    # Responsibility stays a one-finding-at-a-time human decision.
    sneaky = c.patch(f"/api/estates/inspections/{iid}/findings",
                     json={"finding_ids": ["f0"], "review": "confirmed", "responsibility": {"scope": "property"}})
    assert sneaky.status_code == 400
    assert c.patch("/api/estates/inspections/i_missing1234/findings", json={"finding_ids": ["f0"], "review": "confirmed"}).status_code == 404


def test_public_report_hides_staff_notes_and_roommate_ids(client):
    c, _ = client
    pid, (ana, ben) = _unit_with([("Ana", "+15551230001"), ("Ben", "+15551230002")])
    residents = [store.get_occupancy(o)["resident_id"] for o in (ana, ben)]
    findings = [{"id": "f0", "category": "new_damage", "description": "hole", "severity": "moderate", "review": "pending"}]
    findings[0]["cost"] = costs.estimate(findings[0])
    iid = store.create_inspection(pid, {"kind": "move_out", "occupancy_id": ana})["id"]
    store.update_inspection(iid, lambda i: i.update(status="ready", findings=findings, totals=costs.totals(findings)))
    r = c.patch(f"/api/estates/inspections/{iid}/findings/f0", json={
        "review": "confirmed", "note": "Spoke to maintenance", "responsibility": {"scope": "shared", "resident_ids": residents}})
    assert r.status_code == 200
    staff = c.get(f"/api/estates/inspections/{iid}").get_json()["inspection"]["findings"][0]
    assert staff["note"] == "Spoke to maintenance" and staff["responsibility"]["resident_ids"] == residents
    token = store.get_inspection(iid)["share_token"]
    public = c.get(f"/api/estates/public/{token}").get_json()["report"]["findings"][0]
    assert "note" not in public and "reviewed_by" not in public
    assert public["responsibility"] == {"scope": "shared", "residents": 2}
