def test_probes(client):
    r = client.get("/api/v1/healthz")
    assert (r.status_code, r.text) == (200, "ok") and r.headers["content-type"].startswith("text/plain")
    assert client.get("/api/v1/readyz").text == "ready"
