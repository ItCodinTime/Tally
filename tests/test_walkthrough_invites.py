"""Security and occupancy scoping for Android/browser walkthrough fallback."""

from __future__ import annotations

import base64
import json

import pytest
from flask import Flask, jsonify

from mechus.chert_client import mint_livekit_token, room_name_for_meeting
from mechus.estates import store, walkthrough_invites


def _payload(token: str) -> dict:
    raw = token.split(".")[1]
    raw += "=" * (-len(raw) % 4)
    return json.loads(base64.urlsafe_b64decode(raw))


def test_walkthrough_invite_is_hashed_one_time_and_occupancy_scoped(monkeypatch, tmp_path):
    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    prop = store.create_property({"name": "Unit 4B", "tenant": {"name": "Avery"}})
    occupancy = store.list_occupancies(prop["id"], active_only=True)[0]

    raw, record = walkthrough_invites.create(
        property_id=prop["id"],
        occupancy_id=occupancy["id"],
        meeting_id="walk-abc",
        mode="move_out",
        resident_name="Avery",
        ttl_s=300,
    )

    saved = walkthrough_invites.inspect(raw)
    assert saved is not None
    assert raw not in json.dumps(saved)
    assert saved["occupancy_id"] == occupancy["id"]
    assert record["expires_at"] > record["created_at"]
    assert walkthrough_invites.consume(raw)["meeting_id"] == "walk-abc"
    with pytest.raises(ValueError, match="already been used"):
        walkthrough_invites.consume(raw)


def test_walkthrough_invite_expiry_is_enforced(monkeypatch, tmp_path):
    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    prop = store.create_property({"name": "Unit 4B", "tenant": {"name": "Avery"}})
    occupancy = store.list_occupancies(prop["id"], active_only=True)[0]
    raw, record = walkthrough_invites.create(
        property_id=prop["id"], occupancy_id=occupancy["id"], meeting_id="walk-expired",
        mode="move_in", resident_name="Avery", ttl_s=60,
    )
    with pytest.raises(ValueError, match="expired"):
        walkthrough_invites.consume(raw, at=record["expires_at"] + 1)


def test_resident_livekit_token_has_only_one_room_and_short_lifetime():
    room = room_name_for_meeting("walk-abc")
    token = mint_livekit_token(
        api_key="key", api_secret="secret", identity="resident-guest", room=room,
        ttl_s=20 * 60, name="Avery", can_publish=True, can_subscribe=True,
    )
    payload = _payload(token)
    assert payload["sub"] == "resident-guest"
    assert payload["video"] == {
        "room": room,
        "roomJoin": True,
        "canPublish": True,
        "canSubscribe": True,
    }
    assert payload["exp"] - payload["nbf"] == 20 * 60
    assert "roomAdmin" not in payload["video"] and "roomCreate" not in payload["video"]


def test_walkthrough_http_exchange_starts_agent_and_rejects_replay(monkeypatch, tmp_path):
    from mechus import chert_client
    from mechus.estates.routes import bp

    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    monkeypatch.setenv("LIVEKIT_URL", "wss://livekit.example")
    monkeypatch.setenv("LIVEKIT_API_KEY", "key")
    monkeypatch.setenv("LIVEKIT_API_SECRET", "secret")
    monkeypatch.setattr(chert_client, "livekit_sdk_available_reason", lambda: (True, "ok"))
    prop = store.create_property({"name": "Unit 4B", "tenant": {"name": "Avery"}})
    occupancy = store.list_occupancies(prop["id"], active_only=True)[0]
    app = Flask(__name__)
    app.register_blueprint(bp)
    started = []

    @app.post("/api/join-meeting")
    def fake_join():
        from flask import request

        started.append(request.get_json())
        return jsonify({"success": True, "meeting_id": request.json["meeting_id"]})

    client = app.test_client()
    created = client.post(
        f"/api/estates/properties/{prop['id']}/walkthrough-link",
        json={"inspect_mode": "move_out", "occupancy_id": occupancy["id"]},
    )
    assert created.status_code == 200
    walkthrough = created.get_json()["walkthrough"]
    assert started == []  # links do not reserve a worker until the resident opens one
    path = walkthrough["url"].split("http://localhost", 1)[-1]
    assert client.get(path).status_code == 200

    token = path.rsplit("/", 1)[-1]
    joined = client.post(f"/api/estates/walkthrough/{token}/join", json={})
    assert joined.status_code == 200
    assert joined.headers["Cache-Control"] == "no-store, private"
    assert started[0]["join_backend"] == "livekit_guest"
    assert started[0]["inspect_unit"] == occupancy["id"]
    claims = _payload(joined.get_json()["connection"]["token"])
    assert claims["video"]["room"] == room_name_for_meeting(walkthrough["meeting_id"])
    replay = client.post(f"/api/estates/walkthrough/{token}/join", json={})
    assert replay.status_code == 400
    assert "already been used" in replay.get_json()["error"]
