"""Cross-unit list endpoints: filters, facets, pagination, walkthrough state and the review queue."""
import json
import time

import pytest

from mechus.estates import costs, store


def _days(n):
    return time.strftime("%Y-%m-%d", time.localtime(time.time() + n * 86400))


SOON, LATER = _days(10), _days(120)


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    monkeypatch.setenv("MECHUS_NOTES_DIR", str(tmp_path / "notes"))
    monkeypatch.setenv("MECHUS_OUTBOX_WORKER", "0")
    (tmp_path / "notes").mkdir()
    from mechus import api_server

    monkeypatch.setattr(api_server, "_API_KEY", None)
    return api_server.app.test_client(), tmp_path / "notes"


def _unit(name, community, building, residents):
    """A unit with one active occupancy per (name, term, end_date) resident."""
    prop = store.create_property({"name": name, "community": community, "building": building})
    occ_ids = []
    for res_name, term, end in residents:
        rid = store.create_resident(prop["id"], {"name": res_name, "phone": f"+1555{abs(hash(res_name)) % 10**7:07d}"})["id"]
        occ_ids.append(store.create_occupancy(prop["id"], {"resident_id": rid, "academic_term": term, "end_date": end})["id"])
    return prop["id"], occ_ids


def _ready(pid, oid, kind, findings):
    iid = store.create_inspection(pid, {"kind": kind, "occupancy_id": oid})["id"]
    for i, f in enumerate(findings):
        f.setdefault("id", f"f{i}")
        f.setdefault("review", "pending")
        f["cost"] = costs.estimate(f)

    def apply(insp):
        insp.update(status="ready", processed_at=store.now(), findings=findings, totals=costs.totals(findings))

    store.update_inspection(iid, apply)
    return iid


def _check(notes, pid, oid, mid, mode, verdict, findings=()):
    store.append_event(pid, {"kind": "facetime", "direction": "out", "actor": "Tally", "text": "call",
                             "meeting_id": mid, "inspect_mode": mode, "occupancy_id": oid})
    (notes / f"worker-status-{mid}.json").write_text(json.dumps({
        "status": "stopped", "meeting_id": mid,
        "inspection": {"frames_analysed": 20, "verdict": verdict, "findings": list(findings), "tour": {}}}), encoding="utf-8")


@pytest.fixture
def roster(client):
    c, notes = client
    a, (ana, ben) = _unit("4B", "The Nine", "North", [("Ana Ruiz", "Fall 2026", SOON), ("Ben Ode", "Fall 2026", LATER)])
    b, (cy,) = _unit("12", "Oak Street", "House 12", [("Cy Park", "Spring 2027", LATER)])
    _check(notes, a, ana, "in-ana", "move_in", "passed")
    in_ben = _ready(a, ben, "move_in", [{"category": "pre_existing", "description": "scuff", "review": "confirmed"}])
    out_ben = _ready(a, ben, "move_out", [{"category": "new_damage", "description": "hole in door", "severity": "moderate"},
                                          {"category": "cleaning", "description": "oven"}])
    return {"c": c, "notes": notes, "a": a, "b": b, "ana": ana, "ben": ben, "cy": cy, "in_ben": in_ben, "out_ben": out_ben}


def test_residents_have_walkthrough_state_and_facets(roster):
    c = roster["c"]
    d = c.get("/api/estates/residents").get_json()
    assert d["total"] == 3
    assert d["facets"] == {"communities": ["Oak Street", "The Nine"], "buildings": ["House 12", "North"],
                           "terms": ["Fall 2026", "Spring 2027"]}
    by = {r["resident"]["name"]: r for r in d["residents"]}
    assert by["Ana Ruiz"]["move_in_state"] == "done"          # passed live call
    assert by["Ben Ode"]["move_in_state"] == "done"           # uploaded footage, all reviewed
    assert by["Ben Ode"]["move_out_state"] == "needs_review"  # findings still pending
    assert by["Cy Park"]["move_in_state"] == "not_started"
    assert by["Cy Park"]["reminders"] == {"count": 0, "last_at": 0}


def test_residents_filters(roster):
    c = roster["c"]
    names = lambda qs: sorted(r["resident"]["name"] for r in c.get("/api/estates/residents?" + qs).get_json()["residents"])
    assert names("community=The%20Nine") == ["Ana Ruiz", "Ben Ode"]
    assert names("term=Spring%202027") == ["Cy Park"]
    assert names("move_in=not_started") == ["Cy Park"]
    assert names("move_out=needs_review") == ["Ben Ode"]
    assert names("q=ruiz") == ["Ana Ruiz"]
    assert names("q=house%2012") == ["Cy Park"]
    # Buildings facet narrows to the chosen community.
    assert c.get("/api/estates/residents?community=Oak%20Street").get_json()["facets"]["buildings"] == ["House 12"]
    assert c.get("/api/estates/residents?move_in=bogus").status_code == 400
    # The legacy tenants endpoint takes the same filters.
    assert [r["tenant"]["name"] for r in c.get("/api/estates/tenants?term=Spring%202027").get_json()["tenants"]] == ["Cy Park"]


def test_inspections_list_filters_and_pages(roster):
    c = roster["c"]
    d = c.get("/api/estates/inspections").get_json()
    assert d["total"] == 2 and d["next_cursor"] is None
    assert {i["id"] for i in d["inspections"]} == {roster["in_ben"], roster["out_ben"]}
    first = d["inspections"][0]
    assert first["property"]["community"] == "The Nine" and first["resident_name"] == "Ben Ode"
    assert d["facets"]["communities"] == ["The Nine"]

    pending = c.get("/api/estates/inspections?review=pending").get_json()["inspections"]
    assert [i["id"] for i in pending] == [roster["out_ben"]]
    assert [i["id"] for i in c.get("/api/estates/inspections?kind=move_in").get_json()["inspections"]] == [roster["in_ben"]]
    assert c.get("/api/estates/inspections?community=Oak%20Street").get_json()["total"] == 0

    page1 = c.get("/api/estates/inspections?limit=1").get_json()
    assert len(page1["inspections"]) == 1 and page1["next_cursor"] == "1"
    page2 = c.get(f"/api/estates/inspections?limit=1&cursor={page1['next_cursor']}").get_json()
    assert page2["next_cursor"] is None and page2["inspections"][0]["id"] != page1["inspections"][0]["id"]
    assert c.get("/api/estates/inspections?status=nope").status_code == 400
    assert c.get("/api/estates/inspections?limit=abc").status_code == 400
    # The per-inspection route still resolves.
    assert c.get(f"/api/estates/inspections/{roster['in_ben']}").status_code == 200


def test_properties_list_filters(roster):
    c = roster["c"]
    d = c.get("/api/estates/properties?community=Oak%20Street").get_json()
    assert [p["name"] for p in d["properties"]] == ["12"] and d["facets"]["communities"] == ["Oak Street", "The Nine"]
    assert [p["name"] for p in c.get("/api/estates/properties?q=ben").get_json()["properties"]] == ["4B"]
    full = c.get("/api/estates/properties").get_json()["properties"]
    unit = next(p for p in full if p["name"] == "4B")
    assert len(unit["residents"]) == 2 and unit["inspections"] == 2 and unit["latest"]["kind"] == "move_out"


def test_overview_queue_and_kpis(roster):
    c, notes = roster["c"], roster["notes"]
    _check(notes, roster["b"], roster["cy"], "in-cy", "move_in", "needs_review",
           [{"surface": "wall", "issue": "crack", "severity": "minor"}])
    d = c.get("/api/estates/overview").get_json()
    q, k = d["queue"], d["kpis"]
    review = {(r.get("inspection_id") or r.get("meeting_id")) for r in q["review"]}
    assert review == {roster["out_ben"], "in-cy"}
    assert next(r for r in q["review"] if r.get("check"))["resident_name"] == "Cy Park"
    # Ana's lease ends within three weeks, so her missing move-out is chased; Ben's and Cy's are not due yet.
    walks = [(w["resident_name"], w["mode"], w["state"]) for w in q["walkthroughs"]]
    assert walks == [("Ana Ruiz", "move_out", "not_started")]
    assert q["disputes"] == [] and q["failed"] == []
    assert k["beds_total"] == 3 and k["beds_recorded"] == 3
    assert k["items_to_review"] == 2 + 1  # two pending findings + one call needing review
    assert k["reminders_sent"] == 0
    # Existing dashboard fields are still there.
    assert {"attention", "activity", "recent", "people", "messages"} <= d.keys()


def test_dispute_stays_in_queue_until_staff_review_the_finding(roster):
    c, iid = roster["c"], roster["out_ben"]

    def dispute(insp):
        insp.setdefault("responses", {})["f0"] = {"response": "dispute", "note": "was there before", "respondent_name": "Ben Ode",
                                                   "identity_status": "verified", "at": store.now()}

    store.update_inspection(iid, dispute)
    disputes = c.get("/api/estates/overview").get_json()["queue"]["disputes"]
    assert [(x["inspection_id"], x["finding_id"], x["note"]) for x in disputes] == [(iid, "f0", "was there before")]
    assert c.get("/api/estates/inspections?review=disputed").get_json()["inspections"][0]["open_disputes"] == 1

    assert c.patch(f"/api/estates/inspections/{iid}/findings/f0", json={"review": "dismissed"}).status_code == 200
    assert c.get("/api/estates/overview").get_json()["queue"]["disputes"] == []
    # A note alone is not a review.
    store.update_inspection(iid, dispute)
    c.patch(f"/api/estates/inspections/{iid}/findings/f0", json={"note": "asked maintenance"})
    assert len(c.get("/api/estates/overview").get_json()["queue"]["disputes"]) == 1


def test_scan_sees_writes_and_deletes(client):
    pid, _ = _unit("1A", "The Nine", "North", [("Dee", "Fall 2026", "")])
    assert [p["name"] for p in store.scan("properties")] == ["1A"]
    store.patch_property(pid, {"name": "1A renamed"})
    assert [p["name"] for p in store.scan("properties")] == ["1A renamed"]
    store.delete_property(pid)
    assert store.scan("properties") == []
