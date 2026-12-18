"""Android/universal walkthrough invitation delivery."""

from __future__ import annotations

import base64
import json
import urllib.parse
from pathlib import Path

import pytest

from mechus.estates import sms, store


class _Response:
    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self):
        return json.dumps({"sid": "SM123", "status": "queued"}).encode()


def test_twilio_sms_uses_scoped_message_endpoint_and_form(monkeypatch):
    monkeypatch.setenv("TWILIO_ACCOUNT_SID", "AC123")
    monkeypatch.setenv("TWILIO_AUTH_TOKEN", "secret")
    monkeypatch.setenv("TWILIO_MESSAGING_SERVICE_SID", "MG123")
    monkeypatch.delenv("TWILIO_FROM_NUMBER", raising=False)
    sent = []

    def fake_urlopen(request, timeout):
        sent.append((request, timeout))
        return _Response()

    monkeypatch.setattr(sms.urllib.request, "urlopen", fake_urlopen)
    result = sms.send("+1 (555) 123-4567", "Open your private walkthrough")

    request, timeout = sent[0]
    assert request.full_url == "https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json"
    assert timeout == 15.0
    assert request.headers["Authorization"] == "Basic " + base64.b64encode(b"AC123:secret").decode()
    form = urllib.parse.parse_qs(request.data.decode())
    assert form == {
        "To": ["+15551234567"],
        "Body": ["Open your private walkthrough"],
        "MessagingServiceSid": ["MG123"],
    }
    assert result == {"provider": "twilio", "message_id": "SM123", "status": "queued", "to": "+15551234567"}


def test_sms_requires_credentials_and_a_real_phone(monkeypatch):
    for key in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_MESSAGING_SERVICE_SID"):
        monkeypatch.delenv(key, raising=False)
    with pytest.raises(sms.SmsNotConfigured, match="TWILIO_ACCOUNT_SID"):
        sms.send("+15551234567", "hello")
    with pytest.raises(ValueError, match="full mobile number"):
        sms.normalize_phone("resident@example.com")


def test_resident_phone_platform_is_saved_and_editable(monkeypatch, tmp_path):
    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    prop = store.create_property({
        "name": "Unit 4B",
        "tenant": {"name": "Avery", "phone": "+15551230001", "mobile_platform": "android"},
    })
    resident = store.list_residents(prop["id"])[0]
    assert resident["mobile_platform"] == "android"
    assert store.patch_resident(resident["id"], {"mobile_platform": "apple"})["mobile_platform"] == "apple"
    with pytest.raises(ValueError, match="mobile_platform"):
        store.patch_resident(resident["id"], {"mobile_platform": "blackberry"})


def test_resident_apple_id_is_inferred_as_apple(monkeypatch, tmp_path):
    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    prop = store.create_property({"name": "Unit 4B", "tenant": {"name": "Avery", "phone": "avery@example.com"}})
    assert store.list_residents(prop["id"])[0]["mobile_platform"] == "apple"


def test_auto_delivery_uses_only_reliable_platform_signals():
    assert store.mobile_delivery({"phone": "avery@example.com", "mobile_platform": "auto"}) == {
        "platform": "apple", "channel": "facetime", "reason": "apple_id",
    }
    assert store.mobile_delivery({"phone": "+15551234567", "mobile_platform": "android"})["channel"] == "sms"
    assert store.mobile_delivery({"phone": "+15551234567", "mobile_platform": "apple"})["channel"] == "facetime"
    unknown = store.mobile_delivery({"phone": "+15551234567", "mobile_platform": "auto"})
    assert unknown == {"platform": "unknown", "channel": "sms", "reason": "universal_fallback"}


def test_dashboard_exposes_auto_apple_android_and_all_delivery_overrides():
    root = Path(__file__).resolve().parents[1]
    app = root / "mechus/static/app"
    page = "\n".join((app / name).read_text(encoding="utf-8") for name in ("views/residents.js", "ui/unit-dialog.js", "views/unit.js"))
    assert 'value: "auto", text: "Auto · works on any phone"' in page
    assert 'value: "apple", text: "iPhone · FaceTime"' in page
    assert 'value: "android", text: "Android · secure text link"' in page
    assert '"Text walkthrough link"' in page
    assert '"Try FaceTime"' in page
    assert '"Copy link"' in page
    assert "send_sms: sendSms" in page
