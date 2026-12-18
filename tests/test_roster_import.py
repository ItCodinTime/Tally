"""Roster CSV import: preview, per-row errors, unit matching and idempotent re-import."""
import pytest

from mechus.estates import store

CSV = """Community,Building,Unit,Bed,Resident Name,Phone,Email,Term,Start Date,End Date,Platform
The Nine,A,4B,Bed A,Penelope Reyes,+15125550102,pen@example.edu,2026-27,2026-08-15,2027-07-31,iPhone
The Nine,A,4B,Bed B,Joey Tribbiani,+15125550103,,2026-27,2026-08-15,2027-07-31,android
The Nine,B,12,Bed A,Ross Geller,+15125550104,,2026-27,2026-08-15,2027-07-31,
Oak Street,,House 12,,Monica Geller,555-0105,,2026-27,2026-08-15,2027-07-31,
The Nine,B,12,Bed B,,+15125550106,,2026-27,2027-08-15,2027-07-31,blackberry
"""


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    monkeypatch.setenv("MECHUS_NOTES_DIR", str(tmp_path / "notes"))
    (tmp_path / "notes").mkdir()
    from mechus import api_server

    monkeypatch.setattr(api_server, "_API_KEY", None)
    return api_server.app.test_client()


def _import(c, csv, dry_run=False):
    return c.post("/api/estates/roster/import" + ("?dry_run=1" if dry_run else ""), json={"csv": csv})


def test_dry_run_previews_without_writing(client):
    d = _import(client, CSV, dry_run=True).get_json()
    assert d["dry_run"] is True
    assert d["summary"] == {"rows": 5, "ok": 3, "errors": 2, "duplicates": 0, "units_new": 2, "units_touched": 2, "residents_new": 3}
    by_line = {r["line"]: r for r in d["rows"]}
    assert by_line[2]["action"] == "create_unit" and by_line[3]["action"] == "create_unit"
    assert "phone must be a full number like +15551234567" in by_line[5]["errors"]
    assert {"name is required", "end is before start", "platform must be auto, apple or android"} <= set(by_line[6]["errors"])
    assert store.scan("properties") == [] and store.scan("residents") == []


def test_import_creates_units_residents_and_occupancies(client):
    d = _import(client, CSV).get_json()
    assert d["summary"]["residents_new"] == 3 and d["dry_run"] is False
    props = {p["name"]: p for p in store.scan("properties")}
    assert set(props) == {"A · 4B", "B · 12"}
    assert props["A · 4B"]["community"] == "The Nine" and props["A · 4B"]["unit"] == "4B"
    rows = client.get("/api/estates/residents?community=The%20Nine").get_json()["residents"]
    by = {r["resident"]["name"]: r for r in rows}
    assert set(by) == {"Penelope Reyes", "Joey Tribbiani", "Ross Geller"}
    pen = by["Penelope Reyes"]
    assert pen["resident"]["mobile_platform"] == "apple" and pen["resident"]["email"] == "pen@example.edu"
    assert pen["occupancy"]["bed_label"] == "Bed A" and pen["occupancy"]["academic_term"] == "2026-27"
    assert pen["occupancy"]["start_date"] == "2026-08-15" and pen["occupancy"]["end_date"] == "2027-07-31"
    assert by["Joey Tribbiani"]["id"] == pen["id"]  # same unit, two beds


def test_reimport_is_a_no_op_and_matches_existing_units(client):
    _import(client, CSV)
    again = _import(client, CSV, dry_run=True).get_json()["summary"]
    assert again["ok"] == 0 and again["duplicates"] == 3 and again["units_new"] == 0
    assert _import(client, CSV).status_code == 400  # nothing to import
    assert len(store.scan("residents")) == 3

    # A new resident in an existing unit joins that unit (matching is case-insensitive).
    more = "community,building,unit,bed,name,phone\nthe nine,a,4b,Bed C,Chandler Bing,+15125550107\n"
    d = _import(client, more).get_json()
    assert d["rows"][0]["action"] == "create" and d["summary"]["units_new"] == 0
    assert len(store.scan("properties")) == 2 and len(store.scan("residents")) == 4


def test_duplicate_rows_inside_one_file(client):
    csv = "unit,bed,name,phone\n4B,A,Ana,+15551230001\n4B,A,Ana,+15551230001\n"
    d = _import(client, csv, dry_run=True).get_json()
    assert [r["action"] for r in d["rows"]] == ["create_unit", "duplicate"]


def test_matches_units_created_in_the_dashboard(client):
    pid = store.create_property({"name": "4B", "community": "The Nine", "building": "A"})["id"]
    d = _import(client, "community,building,unit,name,phone\nThe Nine,A,4B,Ana,+15551230001\n").get_json()
    assert d["rows"][0]["property_id"] == pid and d["summary"]["units_new"] == 0


@pytest.mark.parametrize("csv, message", [
    ("", "Paste a CSV"),
    ("name,phone\nAna,+15551230001\n", "unit and name"),
    (None, "Paste a CSV"),
])
def test_bad_files(client, csv, message):
    r = _import(client, csv, dry_run=True)
    assert r.status_code == 400 and message in r.get_json()["error"]
