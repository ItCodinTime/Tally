"""Small Twilio SMS client for universal mobile walkthrough invitations."""

from __future__ import annotations

import base64
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any


class SmsNotConfigured(RuntimeError):
    pass


class SmsDeliveryError(RuntimeError):
    pass


@dataclass(frozen=True)
class TwilioSmsConfig:
    account_sid: str
    auth_token: str
    from_number: str
    messaging_service_sid: str

    @classmethod
    def from_env(cls) -> "TwilioSmsConfig":
        return cls(
            account_sid=(os.getenv("TWILIO_ACCOUNT_SID") or "").strip(),
            auth_token=(os.getenv("TWILIO_AUTH_TOKEN") or "").strip(),
            from_number=(os.getenv("TWILIO_FROM_NUMBER") or "").strip(),
            messaging_service_sid=(os.getenv("TWILIO_MESSAGING_SERVICE_SID") or "").strip(),
        )

    def missing(self) -> list[str]:
        missing = []
        if not self.account_sid:
            missing.append("TWILIO_ACCOUNT_SID")
        if not self.auth_token:
            missing.append("TWILIO_AUTH_TOKEN")
        if not self.from_number and not self.messaging_service_sid:
            missing.append("TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID")
        return missing


def configured() -> bool:
    return not TwilioSmsConfig.from_env().missing()


def normalize_phone(value: str) -> str:
    raw = str(value or "").strip()
    phone = "+" + re.sub(r"\D", "", raw)
    if not raw.startswith("+"):
        raise ValueError("SMS requires a full mobile number like +15551234567")
    if not re.fullmatch(r"\+[1-9]\d{7,14}", phone):
        raise ValueError("SMS requires a full mobile number like +15551234567")
    return phone


def send(to: str, body: str, *, timeout_s: float = 15.0) -> dict[str, Any]:
    cfg = TwilioSmsConfig.from_env()
    missing = cfg.missing()
    if missing:
        raise SmsNotConfigured("Android text delivery is not configured: set " + ", ".join(missing))
    phone = normalize_phone(to)
    message = str(body or "").strip()
    if not message:
        raise ValueError("SMS body is empty")
    if len(message) > 1600:
        raise ValueError("SMS body must be 1,600 characters or fewer")

    form = {"To": phone, "Body": message}
    if cfg.messaging_service_sid:
        form["MessagingServiceSid"] = cfg.messaging_service_sid
    else:
        form["From"] = cfg.from_number
    url = f"https://api.twilio.com/2010-04-01/Accounts/{urllib.parse.quote(cfg.account_sid)}/Messages.json"
    auth = base64.b64encode(f"{cfg.account_sid}:{cfg.auth_token}".encode()).decode()
    request = urllib.request.Request(
        url,
        data=urllib.parse.urlencode(form).encode(),
        method="POST",
        headers={
            "Authorization": f"Basic {auth}",
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout_s) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("message")
        except Exception:  # noqa: BLE001
            detail = ""
        raise SmsDeliveryError(f"Twilio SMS failed (HTTP {exc.code}){': ' + detail if detail else ''}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise SmsDeliveryError(f"Could not reach Twilio SMS: {type(exc).__name__}") from None
    if not isinstance(payload, dict) or not payload.get("sid"):
        raise SmsDeliveryError("Twilio SMS returned an invalid response")
    return {
        "provider": "twilio",
        "message_id": str(payload.get("sid") or ""),
        "status": str(payload.get("status") or "queued"),
        "to": phone,
    }
