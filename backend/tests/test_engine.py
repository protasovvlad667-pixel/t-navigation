import os
import pytest
from fastapi.testclient import TestClient

# Use isolated in-memory/temp DB for unit tests
os.environ["APP_ENV"] = "test"
os.environ["DEMO_ENABLED"] = "true"
os.environ["DEMO_ADMIN_SECRET"] = "test-demo-admin-key"
DEMO_ADMIN = {"X-Demo-Key": os.environ["DEMO_ADMIN_SECRET"]}
os.environ["MONITOR_INTERVAL_SECONDS"] = "0"
os.environ["LLM_ENABLED"] = "false"
os.environ["DATABASE_URL"] = "sqlite:///./test_tnavigation.db"

from app.main import app  # noqa: E402


@pytest.fixture(scope="module")
def client():
    if os.path.exists("test_tnavigation.db"):
        os.remove("test_tnavigation.db")
    with TestClient(app) as c:
        yield c
    if os.path.exists("test_tnavigation.db"):
        os.remove("test_tnavigation.db")


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_metrics_benchmark_100_percent(client):
    r = client.post("/api/metrics/benchmark", headers=DEMO_ADMIN)
    assert r.status_code == 200
    data = r.json()
    assert data["profiles_tested"] == 25
    assert data["constraint_violations"] == 0
    assert data["feasible_recommendations_pct"] == 100.0
    assert data["recalculation_success_pct"] == 100.0
    assert data["progress_preservation_pct"] == 100.0


def test_spo_hours_recalc_preserves_progress(client):
    preset = client.post("/api/presets/spo_combo").json()
    headers = {"Authorization": f"Bearer {preset['token']}"}
    plan = preset["plan"]
    assert plan["done_count"] == 2
    assert len(plan["shared_topics"]) >= 2
    assert plan["saved_hours"] > 0

    r2 = client.patch(f"/api/plans/{plan['id']}/hours", json={"hours_per_week": 2}, headers=headers).json()
    assert r2["plan"]["done_count"] == 2
    assert r2["plan"]["status"] == "overload"
    assert len(r2["plan"]["overload_options"]) >= 2

    # Restore 5h
    r3 = client.patch(f"/api/plans/{plan['id']}/hours", json={"hours_per_week": 5}, headers=headers).json()
    assert r3["plan"]["done_count"] == 2
    assert r3["plan"]["status"] == "ok"


def test_synthetic_vuz_agent_updates_plan(client):
    preset = client.post("/api/presets/spo_combo").json()
    headers = {"Authorization": f"Bearer {preset['token']}"}
    prof_id = preset["active_profile"]["id"]

    # Switch Synthetic Vuz to v2 (adds mandatory SQL + earlier deadline)
    assert client.post("/api/demo/synthetic-vuz", headers=DEMO_ADMIN, json={"version": "v2"}).status_code == 200
    agent = client.post("/api/agent/check", headers=DEMO_ADMIN, json={"use_llm": False}).json()
    assert agent["recalculated_plans"] >= 1
    synth_event = [e for e in agent["events"] if "Сириус-Тех" in e["institution"]][0]
    assert synth_event["changed"] is True
    assert any("SQL" in t for t in synth_event["added_topics"])

    bundle = client.get(f"/api/profiles/{prof_id}", headers=headers).json()
    assert bundle["plan"]["done_count"] == 2
    assert "Сириус-Тех" in (bundle["plan"]["alert_title"] or "")
    assert any(st["added_by_rule_change"] for st in bundle["plan"]["steps"])


def test_non_profile_fgos_rejects_vi_and_offers_ege(client):
    r = client.post("/api/programs/evaluate", json={
        "role": "spo",
        "fgos_code": "38.02.01",
        "industry": "ИТ и связь",
        "goal_mode": "vuz",
        "city": "Санкт-Петербург",
        "gpa": 4.6,
        "budget_rub": 0,
        "hours_per_week": 6,
    })
    assert r.status_code == 200
    data = r.json()
    # Non-profile 38.02.01 must NOT get IT VI programs as feasible, MUST get EGE backup (ITMO)
    assert all(p["type"] != "vuz_vi" for p in data["recommended"])
    assert any(p["type"] == "vuz_ege" for p in data["recommended"])
    assert any("38.02.01" in " ".join(p["rejection_reasons"]) for p in data["rejected"])


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def test_catalog_search_filters_and_paging(client):
    universities = client.get("/api/catalog/search?kind=university").json()
    colleges = client.get("/api/catalog/search?kind=college").json()
    assert universities["total"] > 1000 and universities["year"] >= 2025
    assert colleges["total"] > 4000 and colleges["year"] >= 2025
    second = client.get("/api/catalog/search?kind=university&page=2").json()
    assert {i["id"] for i in universities["items"]}.isdisjoint(i["id"] for i in second["items"])
    filtered = client.get("/api/catalog/search", params={
        "kind": "college", "region": "Республика Татарстан", "q": "Казан",
    }).json()
    assert filtered["total"] > 0
    assert all(r["region"] == "Республика Татарстан" for r in filtered["items"])
    programs = client.get("/api/catalog/search?kind=program").json()
    assert not any("Сириус-Тех" in row["institution"] for row in programs["items"])
    assert all(row["last_checked_at"] is None for row in programs["items"])
    assert client.get("/api/catalog/search?kind=bad").status_code == 422


def test_quiz_and_industry_are_driven_by_input(client):
    meta = client.get("/api/catalog/meta").json()
    assert len(meta["industries"]) == 16
    assert len(meta["quiz_questions"]) == 3
    assert len(meta["quiz_interests"]) >= 10
    assert len(meta["vuz_admission_tracks"]) == 6
    assert len(meta["skills_catalog"]) >= 50
    for option in range(6):
        result = client.post("/api/quiz/evaluate", json={"answers": [option] * 3}).json()
        assert len(result["recommendations"]) == 3
        assert meta["quiz_questions"][0]["options"][option] in result["explanation"]
    assert client.post("/api/quiz/evaluate", json={"answers": [0, -1, 0]}).status_code == 422
    # Медицина теперь имеет реальные кураторские программы; неизвестная отрасль — пустой список
    med_result = client.post("/api/programs/evaluate", json={"industry": "Медицина"}).json()
    assert len(med_result["recommended"]) >= 1
    unknown_result = client.post("/api/programs/evaluate", json={"industry": "Несуществующая отрасль"}).json()
    assert unknown_result["recommended"] == []
    assert client.post("/api/programs/evaluate", json={"budget_rub": -1}).status_code == 422


def test_adaptive_quiz_up_to_three_interests(client):
    meta = client.get("/api/catalog/meta").json()
    coding = next(i for i in meta["quiz_interests"] if i["id"] == "coding_tech")
    design = next(i for i in meta["quiz_interests"] if i["id"] == "design_visual")
    options = [
        coding["options"]["task"][0]["id"],
        coding["options"]["role"][0]["id"],
        design["options"]["result"][0]["id"],
    ]
    res = client.post("/api/quiz/evaluate", json={
        "selected_interests": ["coding_tech", "design_visual"],
        "selected_options": options,
        "role": "school",
    })
    assert res.status_code == 200
    data = res.json()
    assert len(data["recommendations"]) == 3
    assert data["recommendations"][0]["name"] == "Информационные технологии и разработка"
    assert "Программирование и цифровые технологии" in data["detected_interests"]
    # Более 3 интересов запрещено
    too_many = client.post("/api/quiz/evaluate", json={
        "selected_interests": ["coding_tech", "design_visual", "medicine_health", "law_society"],
        "selected_options": [],
    })
    assert too_many.status_code == 422


def test_vuz_admission_track_saved_and_evaluated(client):
    created = client.post("/api/profiles", json={
        "role": "school",
        "grade": 11,
        "industry": "Информационные технологии и разработка",
        "goal_mode": "vuz",
        "vuz_admission_track": "olympiad",
        "city": "Санкт-Петербург",
        "budget_rub": 0,
        "hours_per_week": 6,
    })
    assert created.status_code == 200
    body = created.json()
    assert body["profile"]["vuz_admission_track"] == "olympiad"
    olymp_cards = [p for p in body["evaluation"]["recommended"] if p["type"] == "olympiad"]
    assert olymp_cards
    assert any("олимпиад" in " ".join(p["fit_reasons"]).lower() for p in olymp_cards)

    # Неизвестный способ поступления отклоняется валидацией
    bad = client.post("/api/profiles", json={"goal_mode": "vuz", "vuz_admission_track": "magic"})
    assert bad.status_code == 422


def test_account_display_name_update_requires_registered_user(client):
    assert client.patch("/api/auth/me", json={"display_name": "Аноним"}).status_code == 401
    guest = client.post("/api/profiles", json={"city": "Москва"}).json()
    assert client.patch("/api/auth/me", headers=auth(guest["token"]), json={"display_name": "Гость"}).status_code == 401
    demo = client.post("/api/presets/school_it").json()
    assert client.patch("/api/auth/me", headers=auth(demo["token"]), json={"display_name": "Демо"}).status_code == 401

    reg = client.post("/api/auth/register", json={
        "email": "profile-edit@example.org", "password": "strong-password-123", "display_name": "Иван",
    })
    assert reg.status_code == 200
    headers = auth(reg.json()["token"])
    updated = client.patch("/api/auth/me", headers=headers, json={"display_name": "Иван Петров"})
    assert updated.status_code == 200
    assert updated.json()["user"]["display_name"] == "Иван Петров"
    assert client.get("/api/session", headers=headers).json()["user"]["display_name"] == "Иван Петров"


def test_source_conditions_filters_outdated_pre_2026_data(client):
    from app.database import SessionLocal
    from app.models import MetroSourceCheck

    colleges = client.get("/api/catalog/search", params={"kind": "college", "region": "Москва"}).json()
    source_id = colleges["items"][0]["id"]
    pages = [
        {
            "url": "https://example.org/admission",
            "title": "Приёмная комиссия колледжа",
            "kind": "html",
            "relevant": True,
            "year": 2026,
            "checked_at": "2026-05-01T10:00:00",
            "facts": [
                {"kind": "deadline", "text": "Приём документов 2025", "year": 2025, "url": "https://example.org/2025"},
                {"kind": "deadline", "text": "Приём документов 2026", "year": 2026, "url": "https://example.org/2026"},
            ],
            "programs": [
                {"code": "09.02.07", "title": "ИСиП (набор 2025)", "year": 2025, "url": "https://example.org/p25", "attributes": []},
                {"code": "09.02.07", "title": "ИСиП (набор 2026)", "year": 2026, "url": "https://example.org/p26", "attributes": []},
            ],
            "links": [
                {"url": "https://example.org/rules-2025.pdf", "label": "Правила приёма 2025", "document": True},
                {"url": "https://example.org/rules-2026.pdf", "label": "Правила приёма 2026", "document": True},
            ],
        },
        {
            "url": "https://example.org/archive-2025.pdf",
            "title": "Правила приёма 2025",
            "kind": "document",
            "relevant": True,
            "year": 2025,
            "checked_at": "2025-05-01T10:00:00",
            "facts": [],
            "programs": [],
            "links": [],
        },
    ]
    with SessionLocal() as db:
        row = db.get(MetroSourceCheck, source_id)
        if row is None:
            row = MetroSourceCheck(source_id=source_id, state="conditions", pages=pages, changes=[])
            db.add(row)
        else:
            row.state = "conditions"
            row.pages = pages
            row.changes = []
        db.commit()

    cond = client.get(f"/api/catalog/source/{source_id}").json()
    assert [f["year"] for f in cond["facts"]] == [2026]
    assert [p["year"] for p in cond["programs"]] == [2026]
    assert [d["title"] for d in cond["documents"]] == ["Правила приёма 2026"]


def test_guest_progress_and_registration_preserve_ownership(client):
    profile = client.post("/api/profiles", json={"city": "Казань", "gpa": 4.7}).json()
    owner = auth(profile["token"])
    profile_id = profile["profile"]["id"]
    assert client.get(f"/api/profiles/{profile_id}").status_code == 401
    assert client.post("/api/plans/build", headers=owner, json={
        "profile_id": profile_id, "program_ids": [999999],
    }).status_code == 422

    program_id = profile["evaluation"]["recommended"][0]["id"]
    plan = client.post("/api/plans/build", headers=owner, json={
        "profile_id": profile_id, "program_ids": [program_id],
    }).json()["plan"]
    step = plan["steps"][0]
    endpoint = f"/api/plans/{plan['id']}/steps/{step['id']}"
    done = client.patch(endpoint, headers=owner, json={"status": "done"}).json()["plan"]
    assert done["done_count"] == 1
    assert any(st["id"] == step["id"] and st["status"] == "done" for st in done["steps"])
    assert client.patch(endpoint, json={"status": "todo"}).status_code == 401
    registered = client.post("/api/auth/register", headers=owner, json={
        "email": "qa@example.com", "password": "test-pass-123", "guest_profile_id": profile_id,
    })
    assert registered.status_code == 200
    relogin = client.post("/api/auth/login", json={"email": "qa@example.com", "password": "test-pass-123"})
    restored = client.get(f"/api/profiles/{profile_id}", headers=auth(relogin.json()["token"])).json()
    assert restored["plan"]["done_count"] == 1
    assert client.post("/api/auth/login", json={"email": "qa@example.com", "password": "wrong"}).status_code == 401


def test_parent_import_is_one_time_and_keeps_private_data_out(client):
    created = client.post("/api/profiles", json={"label": "Имя школьника", "gpa": 4.7, "city": "Казань"}).json()
    profile_id = created["profile"]["id"]
    code = client.post(f"/api/profiles/{profile_id}/share", headers=auth(created["token"])).json()["code"]
    imported = client.post("/api/profile-import", json={"code": code}).json()
    assert imported["profile"]["role"] == "parent"
    assert imported["profile"]["gpa"] is None and imported["profile"]["label"] == "Ребёнок"
    headers = auth(imported["token"])
    assert client.get(f"/api/profiles/{profile_id}", headers=headers).status_code == 404
    assert client.post("/api/profile-import", json={"code": code}).status_code == 404
    assert client.post("/api/profiles", headers=headers, json={"role": "parent", "label": "Другой"}).status_code == 200
    assert client.post("/api/profiles", headers=headers, json={"role": "parent", "label": "Третий"}).status_code == 400
    assert len(client.get("/api/session", headers=headers).json()["profiles"]) == 2


def test_results_on_each_demo_and_portfolio_verification(client):
    for name in ("school_it", "spo_combo", "parent_view"):
        preset = client.post(f"/api/presets/{name}").json()
        assert preset["plan"]["total_steps"] > 0
        assert client.get("/api/session", headers=auth(preset["token"])).json()["is_example"]

    demo = client.post("/api/presets/spo_combo").json()
    another = client.post("/api/presets/spo_combo").json()
    assert another["plan"]["id"] != demo["plan"]["id"]
    owner = auth(demo["token"])
    url = f"/api/profiles/{demo['active_profile']['id']}/achievements"
    fake_github = client.post(url, headers=owner, json={
        "title": "Проект", "kind": "github", "proof_url_or_code": "https://example.com/github.com/org/repo",
    }).json()
    assert fake_github["achievement"]["verification_status"] == "rejected"
    pending = client.post(url, headers=owner, json={
        "title": "Диплом", "kind": "olympiad", "proof_url_or_code": "RSOSH-2026-12345",
    }).json()["achievement"]
    assert pending["verification_status"] == "pending" and pending["bonus_points"] == 0
    verify = f"/api/achievements/{pending['id']}/demo-verify"
    assert client.post(verify, headers=auth(another["token"])).status_code == 404
    assert client.post(verify, headers=owner).json()["achievement"]["verification_status"] == "verified"


def test_external_source_does_not_fake_a_verified_date(client, monkeypatch):
    from app import agent
    from app.database import SessionLocal
    from app.models import Program, ProgramSourceCheck
    from bs4 import BeautifulSoup
    import json

    with SessionLocal() as db:
        program = db.query(Program).filter_by(slug="vuz-mirea-vi").one()
        program_id, url, title = program.id, program.source_url, program.title

    result = (None, None, None)

    async def fetch(_):
        return {url: result}

    monkeypatch.setattr(agent, "_fetch_sources", fetch)
    payload = {"program_ids": [program_id], "use_llm": False}
    assert client.post("/api/agent/check", headers=DEMO_ADMIN, json=payload).json()["events"][0]["parser_mode"] == "unavailable"
    result = ("a" * 64, "Public text", None)
    assert client.post("/api/agent/check", headers=DEMO_ADMIN, json=payload).json()["events"][0]["parser_mode"] == "source_only"
    with SessionLocal() as db:
        assert db.get(ProgramSourceCheck, program_id).rules_verified_at is None

    data = {"@type": "EducationalOccupationalProgram", "name": title, "applicationDeadline": "2027-07-11"}
    markup = BeautifulSoup(f'<script type="application/ld+json">{json.dumps(data)}</script>', "html.parser")
    result = ("b" * 64, "Updated public text", markup)
    event = client.post("/api/agent/check", headers=DEMO_ADMIN, json=payload).json()["events"][0]
    assert event["changed"] and event["parser_mode"] == "structured_source"
    with SessionLocal() as db:
        assert str(db.get(Program, program_id).deadline_date) == "2027-07-11"
        assert db.get(ProgramSourceCheck, program_id).rules_verified_at is not None


def test_internships_keep_last_successful_snapshot(client, monkeypatch):
    import asyncio
    import httpx
    from app import directory
    from app.database import SessionLocal

    entry = directory._entry({"vacancy": {
        "id": "test-vac", "job-name": "Стажёр аналитик", "employment": "Стажировка",
        "region": {"name": "Москва"}, "company": {"name": "Тест"},
        "vac_url": "https://trudvsem.ru/vacancy/test-vac",
    }})

    async def available(*_):
        return [entry]

    async def failed(*_):
        raise httpx.ReadTimeout("offline")

    monkeypatch.setattr(directory, "_search_internships", available)
    with SessionLocal() as db:
        asyncio.run(directory.sync_internships(db))
    updated = client.get("/api/catalog/search?kind=internship").json()
    assert updated["total"] == 1 and updated["sync_state"] == "updated"

    monkeypatch.setattr(directory, "_search_internships", failed)
    with SessionLocal() as db:
        asyncio.run(directory.sync_internships(db))
    cached = client.get("/api/catalog/search?kind=internship").json()
    assert cached["sync_state"] == "unavailable" and cached["items"] == updated["items"]
    assert cached["synced_at"] == updated["synced_at"]


def test_github_verification_uses_reported_languages(client, monkeypatch):
    import httpx
    from app import engine

    async_client = httpx.AsyncClient

    def upstream(request):
        if request.url.path.endswith("/languages"):
            return httpx.Response(200, json={"Python": 200, "TypeScript": 100})
        return httpx.Response(200, json={"size": 20, "language": "Python", "pushed_at": "2026-12-01T10:00:00Z"})

    monkeypatch.setattr(engine.httpx, "AsyncClient", lambda **_: async_client(transport=httpx.MockTransport(upstream)))
    profile = client.post("/api/profiles", json={}).json()
    program = profile["evaluation"]["recommended"][0]
    plan = client.post("/api/plans/build", headers=auth(profile["token"]), json={
        "profile_id": profile["profile"]["id"], "program_ids": [program["id"]],
    }).json()["plan"]
    response = client.post(
        f"/api/profiles/{profile['profile']['id']}/achievements",
        headers=auth(profile["token"]),
        json={"title": "Проект", "kind": "github", "proof_url_or_code": "https://github.com/user/repo",
              "covered_topic_slugs": ["math_vi"]},
    ).json()
    achievement = response["achievement"]
    assert achievement["verification_status"] == "verified"
    assert "python_basics" in achievement["covered_topic_slugs"]
    assert "web_html_css_js" in achievement["covered_topic_slugs"]
    assert "math_vi" not in achievement["covered_topic_slugs"]
    assert response["plan"]["id"] == plan["id"]


def test_truncated_vacancy_response_recovers_only_complete_rows():
    import json
    from app.directory import _complete_vacancies

    first = {"vacancy": {"id": "complete", "job-name": "Стажёр"}}
    payload = '{"results":{"vacancies":[' + json.dumps(first) + ',{"vacancy":'
    assert list(_complete_vacancies(bytearray(payload.encode()))) == [first]


def test_metro_public_catalog_and_conditions(client):
    coverage = client.get("/api/catalog/coverage", params={"region": "Москва"}).json()["cities"]
    assert len(coverage) == 1
    assert coverage[0]["education_count"] == coverage[0]["sites_count"] >= 310
    assert coverage[0]["career"]
    colleges = client.get("/api/catalog/search", params={"kind": "college", "region": "Санкт-Петербург"}).json()
    assert colleges["total"] >= 110
    assert all(row["region"] == "Санкт-Петербург" and row["monitor"] for row in colleges["items"])
    source = client.get("/api/catalog/source/" + colleges["items"][0]["id"]).json()
    assert source["monitor"]["state"] == "queued"
    assert source["documents"] == [] and source["facts"] == []
    assert client.get("/api/catalog/source/unknown").status_code == 404


def test_demo_administration_requires_separate_key(client):
    assert client.post("/api/demo/synthetic-vuz", json={"version": "v1"}).status_code == 403
    assert client.post("/api/agent/check", json={}).status_code == 403
    assert client.post("/api/metrics/benchmark").status_code == 403
    assert client.get("/api/demo/synthetic-vuz").status_code == 200
    assert client.get("/api/health").json() == {"status": "ok"}


def test_browser_session_is_cookie_only_and_can_be_revoked(client):
    headers = {"X-TN-Browser": "1"}
    profile = client.post("/api/profiles", headers=headers, json={"label": "Браузер"})
    assert profile.status_code == 200 and profile.json()["token"] is None
    cookie = profile.cookies["tn_session"]
    assert "HttpOnly" in profile.headers["set-cookie"]
    assert "SameSite=strict" in profile.headers["set-cookie"]
    profile_path = f"/api/profiles/{profile.json()['profile']['id']}"
    assert client.get(profile_path).status_code == 200
    assert client.post("/api/auth/logout", headers={**headers, "Origin": "https://another.example"}).status_code == 403
    assert client.post("/api/auth/logout", headers=headers).status_code == 200
    assert client.get(profile_path, headers=auth(cookie)).status_code == 401


def test_login_rate_limit_and_request_size(client):
    credentials = {"email": "rate-limit@example.org", "password": "invalid-password"}
    for _ in range(2):
        response = client.post("/api/auth/login", json=credentials)
        assert response.status_code == 401
    throttled = client.post("/api/auth/login", json=credentials)
    assert throttled.status_code == 429 and int(throttled.headers["Retry-After"]) > 0
    assert client.post("/api/profiles", json={"label": "a" * 70_000}).status_code == 413


def test_source_scope_and_vacancy_transport_are_restricted():
    from app.directory import _entry
    from app.public_http import PublicHTTP, source_host

    assert source_host("https://127.0.0.1") is None
    assert not PublicHTTP.allowed("https://other.example.org", {"publisher.example.org"})
    assert not PublicHTTP.allowed("http://publisher.example.org", {"publisher.example.org"}, https_only=True)
    entry = {"id": "test", "job-name": "Стажёр", "vac_url": "http://trudvsem.ru/vacancy/test"}
    assert _entry({"vacancy": entry})["source_url"] == "https://trudvsem.ru/vacancy/test"
    assert _entry({"vacancy": {**entry, "vac_url": "https://another.example/vacancy/test"}}) is None


def test_vacancy_api_accepts_a_successful_empty_result():
    import asyncio
    from contextlib import asynccontextmanager
    from app.directory import INTERNSHIPS, _vacancy_page

    class Response:
        def raise_for_status(self):
            pass

        @property
        def content(self):
            return self

        async def iter_chunked(self, _size):
            yield b'{"status":200,"meta":{"total":0},"results":{}}'

    class Client:
        @asynccontextmanager
        async def stream(self, url, domains, **options):
            assert url == INTERNSHIPS
            assert domains == {"opendata.trudvsem.ru"}
            assert options["https_only"] and not options["subdomains"]
            yield Response()

    async def lookup():
        return await _vacancy_page(Client(), asyncio.Semaphore(1), "стажёрка", INTERNSHIPS, 100, 0)

    assert asyncio.run(lookup()) == (0, [])


def test_quiz_ai_advice_is_opt_in_and_requires_an_account(client, monkeypatch):
    from app import main

    calls = []

    async def advice(**context):
        calls.append(context)
        return "Начни с небольшого самостоятельного задания."

    monkeypatch.setattr(main, "LLM_AVAILABLE", True)
    monkeypatch.setattr(main, "quiz_advice_cache", {})
    monkeypatch.setattr(main, "generate_soft_advice_llm", advice)
    answers = {"answers": [1, 0, 2], "role": "school"}
    assert "ai_tip" not in client.post("/api/quiz/evaluate", json=answers).json()
    request = {**answers, "use_llm": True}
    assert client.post("/api/quiz/evaluate", json=request).status_code == 401
    assert not calls

    user = client.post("/api/auth/register", json={
        "email": "quiz-ai@example.org", "password": "test-quiz-ai-2026", "role": "school",
    })
    assert user.status_code == 200
    headers = auth(user.json()["token"])
    for _ in range(2):
        response = client.post("/api/quiz/evaluate", json=request, headers=headers)
        assert response.status_code == 200
        assert response.json()["ai_tip"] == "Начни с небольшого самостоятельного задания."
    assert len(calls) == 1
    assert set(calls[0]) == {"role", "interests", "industry", "programs"}


def test_sqlite_connections_enforce_foreign_keys():
    from app.database import engine

    with engine.connect() as connection:
        assert connection.exec_driver_sql("PRAGMA foreign_keys").scalar_one() == 1


def test_all_russia_cities_catalog_and_city_aggregator(client):
    res = client.get("/api/catalog/cities")
    assert res.status_code == 200
    data = res.json()
    assert data["total"] > 1000
    assert data["regions_count"] == 89
    names = {c["name"] for c in data["cities"]}
    for expected in ("Москва", "Санкт-Петербург", "Казань", "Екатеринбург", "Краснодар", "Владивосток", "Калининград", "Сочи"):
        assert expected in names

    # Поиск по синониму (Екб -> Екатеринбург) и защита от дублей ё/е (Орел / Орёл)
    ekb = client.get("/api/catalog/cities", params={"q": "Екб"}).json()
    assert ekb["cities"] and ekb["cities"][0]["name"] == "Екатеринбург"
    orel = client.get("/api/catalog/cities", params={"q": "орел"}).json()["cities"]
    orel_in_region = [c for c in orel if c["region"] == "Орловская область"]
    assert len(orel_in_region) == 1
    assert orel_in_region[0]["name"] == "Орёл"
    assert orel_in_region[0]["universities"] >= 6
    assert orel_in_region[0]["colleges"] >= 16

    # Поиск в каталоге по конкретному городу России (вузы и колледжи)
    krd_univs = client.get("/api/catalog/search", params={"kind": "university", "city": "Краснодар"}).json()
    assert krd_univs["total"] >= 10
    vld_colleges = client.get("/api/catalog/search", params={"kind": "college", "city": "Владивосток"}).json()
    assert vld_colleges["total"] >= 15

    # Оценка профиля для любого города РФ возвращает локальный агрегатор (вузы, колледжи, стажировки)
    ev = client.post("/api/programs/evaluate", json={
        "role": "school",
        "grade": 11,
        "industry": "Медицина и здравоохранение",
        "goal_mode": "vuz",
        "city": "Краснодар",
        "budget_rub": 0,
        "hours_per_week": 6,
    }).json()
    city_dir = ev["city_directory"]
    assert city_dir["city"] == "Краснодар"
    assert city_dir["region"] == "Краснодарский край"
    assert city_dir["universities_count"] >= 2
    assert city_dir["colleges_count"] >= 2
    assert len(city_dir["universities"]) >= 1
    assert len(city_dir["colleges"]) >= 1

    # Сборка полноценного плана по реальному колледжу в г. Орёл (из общероссийского реестра)
    orel_prof = client.post("/api/profiles", json={
        "role": "school",
        "grade": 9,
        "industry": "Информационные технологии и разработка",
        "goal_mode": "college",
        "city": "Орёл",
        "budget_rub": 0,
        "hours_per_week": 5,
    })
    assert orel_prof.status_code == 200
    orel_data = orel_prof.json()
    orel_dir = orel_data["evaluation"]["city_directory"]
    assert orel_dir["city"] == "Орёл"
    assert orel_dir["colleges_count"] >= 3
    # Узкопрофильные медколледж, музучилище и медицинские стажировки не должны попадать в подборку по ИТ
    assert all("медицин" not in c["title"].lower() and "музыкальн" not in c["title"].lower() for c in orel_dir["colleges"])
    assert all("врач" not in it["title"].lower() for it in orel_dir["internships"])
    assert all("МЦЕНСК" not in u["title"].upper() and "ЛИВЕНСК" not in u["title"].upper() for u in orel_dir["universities"])
    first_college_id = orel_dir["colleges"][0]["id"]
    built = client.post(
        "/api/plans/build",
        headers=auth(orel_data["token"]),
        json={"profile_id": orel_data["profile"]["id"], "program_ids": [], "directory_ids": [first_college_id]},
    )
    assert built.status_code == 200
    plan = built.json()["plan"]
    assert plan["total_steps"] >= 3
    assert plan["selected_programs"][0]["city"] == "Орёл"
    # Каталог отдаёт короткие читаемые названия учебных заведений
    orel_search = client.get("/api/catalog/search", params={"kind": "college", "city": "Орёл"}).json()
    assert orel_search["items"] and orel_search["items"][0].get("short_title")


def test_ninth_grader_vuz_future_year_and_parent_college_child(client):
    # 9-классник, планирующий идти в 10-11 класс и поступать в вуз в 2029 году, видит вузы с предупреждением об актуальных правилах
    ev_school = client.post("/api/programs/evaluate", json={
        "role": "school",
        "grade": 9,
        "industry": "Информационные технологии и разработка",
        "goal_mode": "vuz",
        "vuz_admission_track": "ege",
        "city": "Москва",
        "target_year": 2029,
        "budget_rub": 0,
        "hours_per_week": 6,
    })
    assert ev_school.status_code == 200
    recs = ev_school.json()["recommended"]
    assert any(p["type"] == "vuz_ege" for p in recs)

    # Родитель ребёнка-студента колледжа (grade=None) получает программы поступления в вуз после колледжа
    ev_parent = client.post("/api/programs/evaluate", json={
        "role": "parent",
        "grade": None,
        "fgos_code": "09.02.07",
        "industry": "Информационные технологии и разработка",
        "goal_mode": "vuz",
        "vuz_admission_track": "vi_spo",
        "city": "Москва",
        "budget_rub": 0,
        "hours_per_week": 6,
    })
    assert ev_parent.status_code == 200
    parent_recs = ev_parent.json()["recommended"]
    assert any(p["type"] == "vuz_vi" for p in parent_recs)


def test_relocation_dorm_ege_and_internship_preferences(client):
    # 1. ЕГЭ предметы + балл пробников + переезд с общежитием
    ev_vuz = client.post("/api/programs/evaluate", json={
        "role": "school",
        "grade": 11,
        "industry": "Информационные технологии и разработка",
        "goal_mode": "vuz",
        "vuz_admission_track": "ege",
        "city": "Орёл",
        "relocation_pref": "relocate",
        "needs_dorm": True,
        "ege_subjects": ["Русский язык", "Профильная математика", "Информатика"],
        "mock_ege_score": 265,
        "budget_rub": 0,
        "hours_per_week": 6,
    })
    assert ev_vuz.status_code == 200
    recs = ev_vuz.json()["recommended"]
    vuz_cards = [p for p in recs if p["type"] == "vuz_ege"]
    assert vuz_cards
    assert any("общежити" in " ".join(p["fit_reasons"]).lower() for p in vuz_cards)
    assert any("предметы егэ" in " ".join(p["fit_reasons"]).lower() for p in vuz_cards)

    # 2. Онлайн-режим отсекает чисто очные программы
    ev_online = client.post("/api/programs/evaluate", json={
        "role": "school",
        "grade": 9,
        "industry": "Информационные технологии и разработка",
        "goal_mode": "college",
        "city": "Москва",
        "relocation_pref": "online",
        "budget_rub": 0,
        "hours_per_week": 5,
    })
    assert ev_online.status_code == 200
    assert all(
        any(k in f"{p['format']} {p['city']}".lower() for k in ("онлайн", "удалённо", "удаленно", "гибрид"))
        for p in ev_online.json()["recommended"]
    )

    # 3. Стажировка: без резюме добавляется шаг резюме, с резюме — зачитывается автоматически
    no_res = client.post("/api/profiles", json={
        "role": "spo",
        "grade": None,
        "industry": "Информационные технологии и разработка",
        "goal_mode": "internship",
        "format_pref": "Гибрид",
        "paid_internship_only": True,
        "has_resume": False,
        "city": "Москва",
        "hours_per_week": 6,
    }).json()
    p1_id = no_res["profile"]["id"]
    intern_ids = [p["id"] for p in no_res["evaluation"]["recommended"] if p["type"] == "internship"][:1]
    assert intern_ids
    plan_no_resume = client.post(
        "/api/plans/build",
        headers=auth(no_res["token"]),
        json={"profile_id": p1_id, "program_ids": intern_ids},
    ).json()["plan"]
    resume_step = next(st for st in plan_no_resume["steps"] if st["topic_slug"] == "interview_prep")
    assert resume_step["status"] == "todo"

    with_res = client.post("/api/profiles", json={
        "role": "spo",
        "grade": None,
        "industry": "Информационные технологии и разработка",
        "goal_mode": "internship",
        "format_pref": "Гибрид",
        "paid_internship_only": True,
        "has_resume": True,
        "city": "Москва",
        "hours_per_week": 6,
    }).json()
    plan_with_resume = client.post(
        "/api/plans/build",
        headers=auth(with_res["token"]),
        json={"profile_id": with_res["profile"]["id"], "program_ids": intern_ids},
    ).json()["plan"]
    credited = next(st for st in plan_with_resume["steps"] if st["topic_slug"] == "interview_prep")
    assert credited["status"] == "done"
    assert credited["covered_by_achievement"] == "Резюме уже готово"


def test_plan_archive_restore_and_ownership_security(client):
    created = client.post("/api/profiles", json={
        "role": "school",
        "grade": 9,
        "industry": "Информационные технологии и разработка",
        "goal_mode": "college",
        "city": "Казань",
        "gpa": 4.8,
        "budget_rub": 0,
        "hours_per_week": 6,
    }).json()
    prof_id = created["profile"]["id"]
    tok = created["token"]
    prog_ids = [p["id"] for p in created["evaluation"]["recommended"][:1]]
    built = client.post("/api/plans/build", headers=auth(tok), json={"profile_id": prof_id, "program_ids": prog_ids}).json()
    first_plan_id = built["plan"]["id"]
    first_step_id = built["plan"]["steps"][0]["id"]
    assert client.patch(f"/api/plans/{first_plan_id}/steps/{first_step_id}", headers=auth(tok), json={"status": "done"}).status_code == 200

    # Проверка прав доступа: без токена 401, чужой пользователь 404
    assert client.post(f"/api/profiles/{prof_id}/archive-plan").status_code == 401
    assert client.post(f"/api/plans/{first_plan_id}/restore").status_code == 401
    other = client.post("/api/profiles", json={"city": "Москва"}).json()
    assert client.post(f"/api/profiles/{prof_id}/archive-plan", headers=auth(other["token"])).status_code == 404
    assert client.post(f"/api/plans/{first_plan_id}/restore", headers=auth(other["token"])).status_code == 404

    # Архивация текущего плана («Я передумал / сменить цель») сохраняет прогресс в истории
    archived = client.post(f"/api/profiles/{prof_id}/archive-plan", headers=auth(tok))
    assert archived.status_code == 200
    body = archived.json()
    assert body["plan"] is None
    assert len(body["plan_history"]) == 1
    assert body["plan_history"][0]["id"] == first_plan_id
    assert body["plan_history"][0]["done_count"] == 1

    # Восстановление прежнего плана из истории возвращает прогресс 100%
    restored = client.post(f"/api/plans/{first_plan_id}/restore", headers=auth(tok))
    assert restored.status_code == 200
    rbody = restored.json()
    assert rbody["plan"]["id"] == first_plan_id
    assert rbody["plan"]["done_count"] == 1
    assert rbody["plan_history"] == []


def test_achievement_topic_inference_and_optional_proof(client):
    from app.engine import infer_achievement_topics

    # 58 реальных формулировок дипломов/сертификатов и ловушек на ложные срабатывания
    cases = [
        ("Призёр олимпиады по информатике", "olympiad", None, {"informatics_oge_ege", "algorithms", "olymp_practice"}, {"math_vi", "pedagogy_methods"}),
        ("Призёр олимпиады по кибербезопасности", "olympiad", None, {"informatics_oge_ege", "olymp_practice"}, {"algorithms", "media_writing"}),
        ("Победитель CTF по информационной безопасности", "olympiad", None, {"informatics_oge_ege", "olymp_practice"}, {"creative_portfolio"}),
        ("Призёр олимпиады по криптографии и защите информации", "olympiad", None, {"informatics_oge_ege", "olymp_practice"}, set()),
        ("Олимпиада по искусственному интеллекту", "olympiad", None, {"algorithms", "python_basics", "olymp_practice"}, {"creative_portfolio", "pedagogy_methods"}),
        ("Курс по машинному обучению и нейросетям", "certificate", None, {"algorithms", "python_basics"}, {"olymp_practice", "creative_portfolio"}),
        ("Курс Python в Т-Образовании", "certificate", None, {"python_basics"}, {"pedagogy_methods", "olymp_practice"}),
        ("Курс по разработке микросервисов на Python", "certificate", None, {"python_basics"}, {"hospitality_service", "web_html_css_js"}),
        ("Курс по разработке Telegram-бота на Python", "certificate", None, {"python_basics"}, {"media_writing"}),
        ("Сертификат по аналитике данных в Excel и SQL", "certificate", None, {"python_basics", "sql_db", "finance_economics"}, {"algorithms"}),
        ("Курс по базам данных PostgreSQL", "certificate", None, {"sql_db"}, {"python_basics"}),
        ("Курс по Java и ООП", "certificate", None, {"oop_arch"}, {"web_html_css_js", "python_basics"}),
        ("Курс по JavaScript и вёрстке", "certificate", None, {"web_html_css_js"}, {"oop_arch"}),
        ("Курс React и TypeScript (фронтенд)", "certificate", None, {"react_frontend"}, {"python_basics"}),
        ("Чемпионат Профессионалы по веб-технологиям", "olympiad", None, {"web_html_css_js"}, {"design_figma"}),
        ("Курс по веб-дизайну в Figma", "certificate", None, {"design_figma"}, {"web_html_css_js"}),
        ("Курс QA-инженер по тестированию ПО", "certificate", None, {"qa_testing"}, {"physics_engineering"}),
        ("Онлайн-тестирование по истории России", "olympiad", None, {"social_studies_exam"}, {"qa_testing"}),
        ("Курс по Git и GitHub", "certificate", None, {"git_workflow"}, set()),
        ("Курс по Digital-маркетингу", "certificate", None, {"product_management"}, {"git_workflow", "media_writing"}),
        ("Курс Python programming", "certificate", None, {"python_basics"}, {"media_writing"}),
        ("Сертификат Academy HTML и CSS", "certificate", None, {"web_html_css_js"}, {"physics_engineering", "algorithms"}),
        ("Олимпиада по программированию на C++", "olympiad", None, {"informatics_oge_ege", "algorithms", "olymp_practice"}, set()),
        ("Олимпиада по спортивному программированию", "olympiad", None, {"algorithms", "olymp_practice"}, set()),
        ("Призёр спортивной олимпиады", "olympiad", "Медицина и здравоохранение", {"bio_chem_med"}, {"algorithms", "informatics_oge_ege"}),
        ("Олимпиадная математика", "certificate", None, {"math_vi"}, {"algorithms", "olymp_practice"}),
        ("Олимпиада Физтех по физике", "olympiad", None, {"physics_engineering", "olymp_practice"}, {"math_vi"}),
        ("Олимпиада Физтех", "olympiad", None, {"math_vi", "physics_engineering", "olymp_practice"}, set()),
        ("Технокубок", "olympiad", None, {"informatics_oge_ege", "algorithms", "olymp_practice"}, set()),
        ("Олимпиада НТО по робототехнике", "olympiad", None, {"physics_engineering", "olymp_practice"}, {"math_vi"}),
        ("Олимпиада НТО", "olympiad", None, {"physics_engineering", "math_vi", "olymp_practice"}, set()),
        ("Олимпиада по астрономии", "olympiad", None, {"physics_engineering", "olymp_practice"}, set()),
        ("Олимпиада Санкт-Петербургского государственного университета по химии", "olympiad", None, {"bio_chem_med"}, {"social_studies_exam", "algorithms"}),
        ("Диплом II степени по биологии", "olympiad", None, {"bio_chem_med"}, {"algorithms", "python_basics"}),
        ("ВсОШ по экологии", "olympiad", None, {"bio_chem_med"}, {"social_studies_exam"}),
        ("Олимпиада по финансовой грамотности", "olympiad", None, {"finance_economics"}, {"russian_exam"}),
        ("Тотальный диктант по русскому языку", "olympiad", None, {"russian_exam"}, {"informatics_oge_ege"}),
        ("Олимпиада по литературе", "olympiad", None, {"russian_exam"}, set()),
        ("Всероссийская олимпиада по праву (Фемида)", "olympiad", None, {"social_studies_exam"}, {"product_management"}),
        ("Кейс-чемпионат по управлению проектами", "olympiad", None, {"product_management"}, {"social_studies_exam"}),
        ("Курс по продвижению в социальных сетях (SMM)", "certificate", None, {"product_management"}, {"child_psychology"}),
        ("Сертификат 1С:Бухгалтерия", "certificate", None, {"finance_economics"}, set()),
        ("Чистая архитектура кода на Kotlin", "certificate", None, {"oop_arch"}, {"arch_drafting"}),
        ("Олимпиада по архитектуре и черчению", "olympiad", None, {"arch_drafting"}, {"oop_arch"}),
        ("Курс AutoCAD и 3D-моделирования в Blender", "certificate", None, {"arch_drafting"}, {"oop_arch"}),
        ("Олимпиада по истории искусств и МХК", "olympiad", None, {"social_studies_exam", "creative_portfolio"}, {"algorithms"}),
        ("Олимпиада по физической культуре", "olympiad", "Медицина и здравоохранение", {"bio_chem_med"}, {"creative_portfolio", "physics_engineering"}),
        ("Олимпиада по английскому языку (IELTS)", "olympiad", None, {"media_writing"}, set()),
        ("Олимпиада по инфокоммуникационным технологиям", "olympiad", None, {"informatics_oge_ege", "olymp_practice"}, {"media_writing"}),
        ("Конкурс «Учитель будущего» по педагогике", "olympiad", None, {"pedagogy_methods"}, set()),
        ("Школа вожатых и детской психологии", "certificate", None, {"child_psychology"}, set()),
        ("Научно-практическая конференция: защита проекта", "olympiad", None, {"public_speaking"}, set()),
        ("Олимпиада по транспортной логистике", "olympiad", None, {"logistics_ops"}, set()),
        ("Чемпионат по поварскому делу и кулинарии", "olympiad", None, {"hospitality_service"}, set()),
        ("Победитель хакатона", "olympiad", None, {"github_portfolio", "product_management"}, set()),
        ("Хакатон по Python", "olympiad", None, {"python_basics"}, {"product_management", "github_portfolio"}),
        ("Грамота участника", "olympiad", "Ветеринария и работа с животными", {"bio_chem_med"}, {"python_basics"}),
        ("Диплом конкурса", "certificate", "Психология и социальная поддержка", {"child_psychology"}, {"python_basics"}),
    ]
    for title, kind, industry, must_have, must_not_have in cases:
        got = set(infer_achievement_topics(title, kind, industry))
        assert must_have.issubset(got), f"{title!r}: ожидалось {must_have}, получено {got}"
        assert got.isdisjoint(must_not_have), f"{title!r}: лишние темы {got & must_not_have} (получено {got})"

    created = client.post("/api/profiles", json={
        "role": "school",
        "grade": 10,
        "industry": "Инженерия, робототехника и производство",
        "goal_mode": "vuz",
        "city": "Москва",
        "hours_per_week": 6,
    }).json()
    prof_id = created["profile"]["id"]
    tok = created["token"]

    # Диплом олимпиады БЕЗ номера принимается в портфолио со статусом pending, без авто-БВИ и с авто-темами
    res = client.post(
        f"/api/profiles/{prof_id}/achievements",
        headers=auth(tok),
        json={
            "title": "Призёр регионального этапа по физике",
            "kind": "olympiad",
            "proof_url_or_code": "",
            "covered_topic_slugs": [],
        },
    )
    assert res.status_code == 200
    ach = res.json()["achievement"]
    assert ach["verification_status"] == "pending"
    assert ach["bonus_points"] == 0
    assert "physics_engineering" in ach["covered_topic_slugs"]

    # И этот диплом сразу засчитывает тему в личном плане подготовки
    prog_ids = [p["id"] for p in created["evaluation"]["recommended"][:1]]
    if prog_ids:
        built = client.post("/api/plans/build", headers=auth(tok), json={"profile_id": prof_id, "program_ids": prog_ids}).json()["plan"]
        phys_steps = [s for s in built["steps"] if s["topic_slug"] == "physics_engineering"]
        assert phys_steps and phys_steps[0]["status"] == "done"
        assert phys_steps[0]["covered_by_achievement"] == "Призёр регионального этапа по физике"

    # Сертификат без номера также засчитывает тему, а слишком короткий код отклоняется
    cert = client.post(
        f"/api/profiles/{prof_id}/achievements",
        headers=auth(tok),
        json={"title": "Курс Python в Т-Образовании", "kind": "certificate", "proof_url_or_code": "", "covered_topic_slugs": []},
    ).json()["achievement"]
    assert cert["verification_status"] == "pending"
    assert cert["covered_topic_slugs"] == ["python_basics"]

    short_code = client.post(
        f"/api/profiles/{prof_id}/achievements",
        headers=auth(tok),
        json={"title": "Диплом по физике", "kind": "olympiad", "proof_url_or_code": "12", "covered_topic_slugs": []},
    ).json()["achievement"]
    assert short_code["verification_status"] == "rejected"

    # Для GitHub пустая ссылка по-прежнему отклоняется
    gh = client.post(
        f"/api/profiles/{prof_id}/achievements",
        headers=auth(tok),
        json={"title": "Проект", "kind": "github", "proof_url_or_code": ""},
    )
    assert gh.status_code == 200
    assert gh.json()["achievement"]["verification_status"] == "rejected"


def test_guest_role_switch_7th_grade_vuz_college_at_vuz_and_account_role(client):
    from app.directory import _is_college_at_vuz

    # 1) Колледж при вузе определяется корректно (не путается с обычным колледжем)
    assert _is_college_at_vuz("Ульяновский государственный технический университет", "college") is True
    assert _is_college_at_vuz("Ульяновский профессионально-политехнический колледж", "college") is False
    assert _is_college_at_vuz("Ульяновский государственный технический университет", "university") is False

    # 2) Неавторизованный гость: родитель создаёт ребёнка, затем переключается на школьника — дети не утекают!
    parent_res = client.post("/api/profiles", json={"role": "parent", "label": "Акакий", "grade": 7, "city": "Москва"})
    assert parent_res.status_code == 200
    parent_tok = parent_res.json()["token"]
    assert len(parent_res.json()["profiles"]) == 1

    school_res = client.post(
        "/api/profiles",
        headers=auth(parent_tok),
        json={"role": "school", "label": "Мой маршрут", "grade": 7, "goal_mode": "vuz", "city": "Москва", "budget_rub": 0},
    )
    assert school_res.status_code == 200
    school_body = school_res.json()
    assert school_body["token"] is not None and school_body["token"] != parent_tok
    assert all(p["role"] == "school" for p in school_body["profiles"])
    # 7-классник с целью «в вуз» получает реальные вузовские / олимпиадные программы, не отсеиваясь по 10 классу
    assert any(c["type"] in ("vuz_ege", "olympiad") for c in school_body["evaluation"]["recommended"])

    # 3) Шаг gpa_audit персонализируется под указанный средний балл аттестата
    high_gpa = client.post(
        "/api/profiles",
        json={"role": "school", "grade": 9, "goal_mode": "college", "city": "Москва", "gpa": 4.9, "budget_rub": 0},
    ).json()
    prog_id = high_gpa["evaluation"]["recommended"][0]["id"]
    built = client.post(
        "/api/plans/build",
        headers=auth(high_gpa["token"]),
        json={"profile_id": high_gpa["profile"]["id"], "program_ids": [prog_id]},
    ).json()["plan"]
    gpa_steps = [s for s in built["steps"] if s["topic_slug"] == "gpa_audit"]
    if gpa_steps:
        assert "4.90" in gpa_steps[0]["action_title"]
        assert "Рассчитать" not in gpa_steps[0]["action_title"]

    # 4) Авторизованный пользователь может сменить роль в Личном кабинете (school -> spo)
    reg = client.post("/api/auth/register", json={
        "email": "role-switch@example.org", "password": "test-password-123", "display_name": "Екатерина", "role": "school",
    }).json()
    upd = client.patch(
        "/api/auth/me",
        headers=auth(reg["token"]),
        json={"role": "spo"},
    )
    assert upd.status_code == 200
    assert upd.json()["user"]["role"] == "spo"
    assert upd.json()["profiles"][0]["role"] == "spo"
    assert upd.json()["profiles"][0]["grade"] is None
