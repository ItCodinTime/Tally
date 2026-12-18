"""Staff sign-in: sessions, CSRF header, rate limits, admin staff management, API key fallback."""
import pytest

from mechus.estates import auth, store

H = {"X-Tally-Request": "1"}
PASSWORD = "correct horse battery"


@pytest.fixture
def server(monkeypatch, tmp_path):
    from mechus import api_server

    monkeypatch.setenv("MECHUS_ESTATES_DIR", str(tmp_path / "estates"))
    monkeypatch.setenv("MECHUS_NOTES_DIR", str(tmp_path / "notes"))
    monkeypatch.setenv("MECHUS_OUTBOX_WORKER", "0")
    for name in ("MECHUS_ADMIN_EMAIL", "MECHUS_ADMIN_PASSWORD", "MECHUS_CORS_ORIGINS", "MECHUS_COOKIE_SECURE"):
        monkeypatch.delenv(name, raising=False)
    (tmp_path / "notes").mkdir()
    monkeypatch.setattr(api_server, "_API_KEY", None)
    auth.reset_rate_limits()
    yield api_server
    auth.reset_rate_limits()


@pytest.fixture
def admin(server):
    return auth.create_staff("Admin@Example.com", PASSWORD, name="Dana Ortiz", role="admin")


def _login(c, email="admin@example.com", password=PASSWORD):
    return c.post("/api/auth/login", json={"email": email, "password": password}, headers=H)


def test_open_when_nothing_is_configured(server):
    c = server.app.test_client()
    assert c.get("/api/estates/properties").status_code == 200
    me = c.get("/api/auth/me").get_json()
    assert me["enabled"] is False and me["user"] is None and me["key_required"] is False


def test_staff_account_turns_sign_in_on(server, admin):
    c = server.app.test_client()
    r = c.get("/api/estates/properties")
    assert r.status_code == 401 and r.get_json()["code"] == "auth_required" and r.get_json()["login"] is True
    assert c.get("/api/auth/me").get_json() == {"success": True, "enabled": True, "user": None, "via": "", "key_required": False}
    # Pages, report links and webhooks stay public.
    for path in ("/dashboard", "/health", "/static/app/main.js"):
        assert c.get(path).status_code != 401, path


def test_login_session_and_logout(server, admin):
    c = server.app.test_client()
    r = _login(c, email="  ADMIN@example.com ")
    assert r.status_code == 200 and r.get_json()["user"]["email"] == "admin@example.com"
    assert "password_hash" not in r.get_json()["user"]
    cookie = r.headers["Set-Cookie"]
    assert "tally_session=" in cookie and "HttpOnly" in cookie and "SameSite=Lax" in cookie
    token = c.get_cookie("tally_session").value
    assert token not in str(list((store.base_dir() / "auth").rglob("*")))  # only the hash is stored

    assert c.get("/api/estates/properties").status_code == 200
    me = c.get("/api/auth/me").get_json()
    assert me["user"]["name"] == "Dana Ortiz" and me["via"] == "session"

    assert c.post("/api/auth/logout", headers=H).status_code == 200
    assert c.get("/api/estates/properties").status_code == 401
    # The old cookie value is dead server-side, not just cleared in the browser.
    c.set_cookie("tally_session", token)
    assert c.get("/api/estates/properties").status_code == 401


def test_cookie_writes_need_the_app_header(server, admin):
    c = server.app.test_client()
    _login(c)
    r = c.post("/api/estates/properties", json={"name": "4B"})
    assert r.status_code == 403 and r.get_json()["code"] == "csrf"
    assert c.post("/api/estates/properties", json={"name": "4B"}, headers=H).status_code == 200
    # Reads don't need it, and login itself requires it.
    assert c.get("/api/estates/properties").status_code == 200
    assert c.post("/api/auth/login", json={"email": "admin@example.com", "password": PASSWORD}).status_code == 403


def test_wrong_password_and_rate_limit(server, admin):
    c = server.app.test_client()
    for _ in range(auth.MAX_FAILS_PER_EMAIL):
        r = _login(c, password="wrong password!!")
        assert r.status_code == 401 and "incorrect" in r.get_json()["error"]
    blocked = _login(c)  # even the right password waits out the window
    assert blocked.status_code == 429 and int(blocked.headers["Retry-After"]) > 0
    assert _login(c, email="nobody@example.com", password="x" * 12).status_code == 401  # other emails unaffected


def test_unknown_email_and_disabled_account(server, admin):
    c = server.app.test_client()
    assert _login(c, email="ghost@example.com").status_code == 401
    staff = auth.create_staff("sam@example.com", PASSWORD, name="Sam")
    other = server.app.test_client()
    assert _login(other, email="sam@example.com").status_code == 200
    assert other.get("/api/estates/properties").status_code == 200
    _login(c)
    assert c.patch(f"/api/auth/staff/{staff['id']}", json={"active": False}, headers=H).status_code == 200
    assert other.get("/api/estates/properties").status_code == 401  # sessions end immediately
    assert _login(other, email="sam@example.com").status_code == 401


def test_api_key_still_works_alongside_sessions(server, admin, monkeypatch):
    monkeypatch.setattr(server, "_API_KEY", "worker-key")
    c = server.app.test_client()
    assert c.get("/api/estates/properties", headers={"X-API-Key": "worker-key"}).status_code == 200
    assert c.get("/api/estates/properties", headers={"Authorization": "Bearer worker-key"}).status_code == 200
    assert c.post("/api/estates/properties", json={"name": "4B"}, headers={"X-API-Key": "worker-key"}).status_code == 200
    assert c.get("/api/estates/properties", headers={"X-API-Key": "nope"}).status_code == 401
    _login(c)
    assert c.get("/api/estates/properties").status_code == 200


def test_api_key_only_server_reports_key_required(server, monkeypatch):
    monkeypatch.setattr(server, "_API_KEY", "worker-key")
    c = server.app.test_client()
    me = c.get("/api/auth/me").get_json()
    assert me["enabled"] is False and me["key_required"] is True
    r = c.get("/api/estates/properties")
    assert r.status_code == 401 and r.get_json()["login"] is False
    assert c.get("/api/auth/me", headers={"X-API-Key": "worker-key"}).get_json()["key_required"] is False


def test_admin_manages_staff(server, admin):
    c = server.app.test_client()
    _login(c)
    created = c.post("/api/auth/staff", json={"email": "sam@example.com", "password": PASSWORD, "name": "Sam"}, headers=H)
    assert created.status_code == 201 and created.get_json()["staff"]["role"] == "staff"
    assert c.post("/api/auth/staff", json={"email": "sam@example.com", "password": PASSWORD}, headers=H).status_code == 400
    assert c.post("/api/auth/staff", json={"email": "x@example.com", "password": "short"}, headers=H).status_code == 400
    assert [s["email"] for s in c.get("/api/auth/staff").get_json()["staff"]] == ["admin@example.com", "sam@example.com"]
    # You cannot lock yourself (or the last admin) out.
    assert c.patch(f"/api/auth/staff/{admin['id']}", json={"active": False}, headers=H).status_code == 400
    assert c.patch(f"/api/auth/staff/{admin['id']}", json={"role": "staff"}, headers=H).status_code == 400
    assert c.patch("/api/auth/staff/s_missing12345", json={"active": False}, headers=H).status_code == 404

    sam = server.app.test_client()
    _login(sam, email="sam@example.com")
    assert sam.get("/api/auth/staff").status_code == 403
    assert sam.post("/api/auth/staff", json={"email": "z@example.com", "password": PASSWORD}, headers=H).status_code == 403


def test_bootstrap_admin_from_environment(server, monkeypatch):
    monkeypatch.setenv("MECHUS_ADMIN_EMAIL", "owner@example.com")
    monkeypatch.setenv("MECHUS_ADMIN_PASSWORD", PASSWORD)
    c = server.app.test_client()
    assert c.get("/api/auth/me").get_json()["enabled"] is True
    assert _login(c, email="owner@example.com").get_json()["user"]["role"] == "admin"
    assert len(auth.list_staff()) == 1


def test_cli_creates_admin(server, monkeypatch, capsys):
    monkeypatch.setenv("MECHUS_ADMIN_PASSWORD", PASSWORD)
    assert auth.main(["create-admin", "--email", "cli@example.com", "--name", "Cli"]) == 0
    assert auth.find_by_email("cli@example.com")["role"] == "admin"
    assert auth.main(["create-admin", "--email", "cli@example.com"]) == 1


def test_cross_origin_dashboard_gets_samesite_none(server, admin, monkeypatch):
    monkeypatch.setenv("MECHUS_CORS_ORIGINS", "https://tally.example")
    cookie = _login(server.app.test_client()).headers["Set-Cookie"]
    assert "SameSite=None" in cookie and "Secure" in cookie


def test_review_records_who_reviewed(server, admin):
    from mechus.estates import costs

    c = server.app.test_client()
    _login(c)
    pid = store.create_property({"name": "4B", "tenant": {"name": "Ana", "phone": "+15551230001"}})["id"]
    f = {"id": "f0", "category": "new_damage", "description": "hole", "review": "pending"}
    f["cost"] = costs.estimate(f)
    iid = store.create_inspection(pid, {"kind": "move_out"})["id"]
    store.update_inspection(iid, lambda i: i.update(status="ready", findings=[f], totals=costs.totals([f])))
    r = c.patch(f"/api/estates/inspections/{iid}/findings/f0", json={"review": "confirmed"}, headers=H)
    assert r.get_json()["inspection"]["findings"][0]["reviewed_by"] == "Dana Ortiz"


def test_first_admin_can_be_created_from_settings_while_sign_in_is_off(server):
    c = server.app.test_client()
    r = c.post("/api/auth/staff", json={"email": "first@example.com", "password": PASSWORD, "name": "First", "role": "staff"}, headers=H)
    assert r.status_code == 201 and r.get_json()["staff"]["role"] == "admin"  # the first account is always an admin
    # Sign-in is now on: the same anonymous caller can't add more.
    assert c.post("/api/auth/staff", json={"email": "second@example.com", "password": PASSWORD}, headers=H).status_code == 401
    assert _login(c, email="first@example.com").status_code == 200
