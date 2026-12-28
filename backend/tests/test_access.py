"""The API has no login: only this app's own pages may use it, and only under this machine's names."""
import pytest

from app.core.config import Settings

FOREIGN = {"Origin": "https://evil.example"}
OWN = ["http://localhost:8020", "http://localhost:5173", "http://127.0.0.1:8000"]


async def essay_id(client):
    return (await client.post("/api/essays", json={"prompt": "Work?", "essay_type": "free"})).json()["id"]


@pytest.mark.anyio
async def test_a_page_of_another_site_can_neither_read_nor_change_anything(client):
    e = await essay_id(client)
    for headers in (FOREIGN, {"Origin": "null"}, {"Origin": "https://localhost.evil.example"}):
        assert (await client.delete(f"/api/essays/{e}", headers=headers)).status_code == 403
        assert (await client.post("/api/essays", json={"prompt": "Work?"}, headers=headers)).status_code == 403
        res = await client.get("/api/essays", headers=headers)
        assert "access-control-allow-origin" not in res.headers      # the browser keeps the answer from the page
    preflight = await client.options("/api/essays", headers={**FOREIGN, "Access-Control-Request-Method": "DELETE"})
    assert "access-control-allow-origin" not in preflight.headers
    assert len((await client.get("/api/essays")).json()["essays"]) == 1


@pytest.mark.anyio
@pytest.mark.parametrize("origin", OWN)
async def test_the_apps_own_pages_can_change_things(client, origin):
    e = await essay_id(client)
    res = await client.patch(f"/api/essays/{e}", json={"content": "Text."}, headers={"Origin": origin})
    assert res.status_code == 200


@pytest.mark.anyio
@pytest.mark.parametrize("host,status", [("localhost:8020", 200), ("127.0.0.1:8000", 200), ("evil.example:8000", 400)])
async def test_only_this_machines_names_are_answered(client, host, status):
    assert (await client.get("/api/essays", headers={"Host": host})).status_code == status


def test_the_server_listens_on_this_machine_only_unless_told_otherwise(monkeypatch):
    monkeypatch.delenv("HOST", raising=False)
    assert Settings().HOST == "127.0.0.1"
    monkeypatch.setenv("HOST", "0.0.0.0")
    monkeypatch.setenv("ALLOWED_HOSTS", "localhost, my-mac.local")
    assert Settings().HOST == "0.0.0.0" and Settings().ALLOWED_HOSTS == ["localhost", "my-mac.local"]
