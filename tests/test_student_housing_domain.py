"""Canonical resident/occupancy behavior for the student-housing product."""

import pytest

from mechus.estates import messaging, store
from mechus.inspection import latest_baseline_records


def test_legacy_tenant_is_backfilled_as_resident_and_occupancy(monkeypatch, tmp_path):
    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    prop = store.create_property({
        "name": "The Nine · 4B",
        "community": "The Nine",
        "building": "A",
        "unit": "4B",
        "tenant": {"name": "Avery", "phone": "+15551230001"},
        "occupancy": {"academic_term": "Fall 2027", "bed_label": "Bed A"},
    })

    residents = store.list_residents(prop["id"])
    occupancies = store.list_occupancies(prop["id"])
    assert prop["kind"] == "student_housing"
    assert len(residents) == len(occupancies) == 1
    assert occupancies[0]["resident_id"] == residents[0]["id"]
    assert occupancies[0]["status"] == "active"
    assert occupancies[0]["academic_term"] == "Fall 2027" and occupancies[0]["bed_label"] == "Bed A"
    ended = store.patch_occupancy(occupancies[0]["id"], {"status": "ended", "end_date": "2027-05-15"})
    assert ended["status"] == "ended" and ended["end_date"] == "2027-05-15"


def test_move_out_baseline_is_scoped_to_the_resident_occupancy(monkeypatch, tmp_path):
    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    prop = store.create_property({"name": "Unit 4B"})
    first = store.create_resident(prop["id"], {"name": "Avery"})
    second = store.create_resident(prop["id"], {"name": "Jordan"})
    occ1 = store.create_occupancy(prop["id"], {"resident_id": first["id"], "status": "active", "bed_label": "A"})
    occ2 = store.create_occupancy(prop["id"], {"resident_id": second["id"], "status": "active", "bed_label": "B"})

    baseline1 = store.create_inspection(prop["id"], {"kind": "move_in", "occupancy_id": occ1["id"]})
    baseline2 = store.create_inspection(prop["id"], {"kind": "move_in", "occupancy_id": occ2["id"]})
    store.update_inspection(baseline1["id"], lambda i: i.update(status="ready"))
    store.update_inspection(baseline2["id"], lambda i: i.update(status="ready"))

    move_out = store.create_inspection(prop["id"], {"kind": "move_out", "occupancy_id": occ1["id"]})
    assert move_out["compare_to"] == baseline1["id"]
    assert move_out["compare_to"] != baseline2["id"]
    with pytest.raises(ValueError, match="occupancy_id is required"):
        store.create_inspection(prop["id"], {"kind": "move_out"})
    with pytest.raises(ValueError, match="same occupancy"):
        store.create_inspection(prop["id"], {"kind": "move_out", "occupancy_id": occ1["id"], "compare_to": baseline2["id"]})


def test_live_baseline_only_uses_latest_move_in_walkthrough():
    rows = [
        {"meeting_id": "old", "at": 1, "jpeg": b"old-1"},
        {"meeting_id": "old", "at": 2, "jpeg": b"old-2"},
        {"meeting_id": "new", "at": 10, "jpeg": b"new-1"},
        {"meeting_id": "new", "at": 11, "jpeg": b"new-2"},
    ]
    assert [r["jpeg"] for r in latest_baseline_records(rows)] == [b"new-1", b"new-2"]


def test_live_call_uses_occupancy_and_dials_that_resident(monkeypatch, tmp_path):
    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    for key in ("CHERT_API_KEY", "CHERT_PROJECT_ID", "CHERT_LINE_ID", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"):
        monkeypatch.setenv(key, "configured")
    prop = store.create_property({"name": "Unit 4B", "tenant": {"name": "Avery", "phone": "+15551230001"}})
    jordan = store.create_resident(prop["id"], {"name": "Jordan", "phone": "+15551230002"})
    occupancy = store.create_occupancy(prop["id"], {"resident_id": jordan["id"], "status": "active", "bed_label": "B"})
    sent = []

    messaging.facetime(
        prop["id"], "tenant", inspect_mode="move_out", occupancy_id=occupancy["id"],
        start_call=lambda payload: sent.append(payload) or {"meeting_id": "call-1"},
    )

    assert sent[0]["destination"] == "+15551230002"
    assert sent[0]["inspect_unit"] == occupancy["id"]
