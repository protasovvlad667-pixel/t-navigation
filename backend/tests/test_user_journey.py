import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app import database, engine, main, maintenance
from app.auth import SESSION_COOKIE


@pytest.fixture
def browser(tmp_path, monkeypatch):
    db_engine = create_engine(f"sqlite:///{tmp_path / 'journey.db'}")
    event.listen(db_engine, "connect", database.enforce_foreign_keys)
    sessions = sessionmaker(bind=db_engine, autoflush=False)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    monkeypatch.setattr(maintenance, "SessionLocal", sessions)
    monkeypatch.setattr(maintenance, "engine", db_engine)
    with TestClient(main.app, headers={"X-TN-Browser": "1"}) as client:
        yield client
    db_engine.dispose()


def build_school_plan(browser):
    answers = [3, 3, 3]
    quiz = browser.post("/api/quiz/evaluate", json={"answers": answers})
    assert quiz.status_code == 200
    result = quiz.json()
    assert result["recommendations"][0]["name"] == "Информационные технологии и разработка"

    response = browser.post("/api/profiles", json={
        "role": "school",
        "grade": 9,
        "city": "Казань",
        "gpa": 5,
        "industry": result["recommendations"][0]["name"],
        "quiz_answers": answers,
        "interests": result["detected_interests"],
        "hours_per_week": 5,
        "budget_rub": 0,
    })
    assert response.status_code == 200
    assert "httponly" in response.headers["Set-Cookie"].lower()
    assert response.json()["token"] is None
    profile_id = response.json()["profile"]["id"]
    programs = response.json()["evaluation"]["recommended"]
    college = next(p for p in programs if p["slug"] == "college-kazan-ktits")
    assert college["budget_chance"] == "Высокий"
    built = browser.post("/api/plans/build", json={"profile_id": profile_id, "program_ids": [college["id"]]})
    assert built.status_code == 200
    return profile_id, built.json()["plan"]


def test_guest_can_change_weekly_hours_and_keep_completed_step(browser):
    profile_id, plan = build_school_plan(browser)
    step = plan["steps"][0]
    path = f"/api/plans/{plan['id']}"

    checked = browser.patch(f"{path}/steps/{step['id']}", json={"status": "done"})
    assert checked.status_code == 200
    assert checked.json()["plan"]["done_count"] == 1

    changed = browser.patch(f"{path}/hours", json={"hours_per_week": 9})
    assert changed.status_code == 200
    assert changed.json()["profile"]["hours_per_week"] == 9

    loaded = browser.get(f"/api/profiles/{profile_id}").json()
    assert loaded["profile"]["quiz_answers"] == [3, 3, 3]
    assert loaded["profile"]["hours_per_week"] == 9
    assert loaded["plan"]["id"] == plan["id"]
    assert loaded["plan"]["selected_program_ids"] == plan["selected_program_ids"]
    assert loaded["plan"]["done_count"] == 1
    assert any(st["id"] == step["id"] and st["status"] == "done" for st in loaded["plan"]["steps"])


def test_registration_keeps_the_guest_plan_and_rotates_the_session(browser):
    profile_id, plan = build_school_plan(browser)
    old_session = browser.cookies[SESSION_COOKIE]
    step_url = f"/api/plans/{plan['id']}/steps/{plan['steps'][0]['id']}"
    assert browser.patch(step_url, json={"status": "done"}).status_code == 200
    credentials = {"email": "journey@example.org", "password": "journey-test-password"}

    registered = browser.post("/api/auth/register", json={**credentials, "guest_profile_id": profile_id})
    assert registered.status_code == 200
    assert registered.json()["profile"]["id"] == profile_id
    assert browser.cookies[SESSION_COOKIE] != old_session

    with TestClient(main.app, cookies={SESSION_COOKIE: old_session}) as visitor:
        assert visitor.get(f"/api/profiles/{profile_id}").status_code == 401

    assert browser.post("/api/auth/logout").status_code == 200
    assert browser.get(f"/api/profiles/{profile_id}").status_code == 401
    assert browser.post("/api/auth/login", json=credentials).status_code == 200
    restored = browser.get(f"/api/profiles/{profile_id}").json()["plan"]
    assert restored["id"] == plan["id"]
    assert restored["done_count"] == 1


def test_verified_github_project_credits_a_real_plan_step(browser, monkeypatch):
    profile_id, plan = build_school_plan(browser)
    python_step = next(step for step in plan["steps"] if step["topic_slug"] == "python_basics")
    assert python_step["status"] == "todo"
    async_client = httpx.AsyncClient
    repository = httpx.URL("https://api.github.com/repos/student/course-project")

    def github_response(request):
        if request.url == repository:
            return httpx.Response(200, json={"size": 24, "language": "Python"})
        assert request.url == repository.copy_with(path=f"{repository.path}/languages")
        return httpx.Response(200, json={"Python": 220, "TypeScript": 50})

    transport = httpx.MockTransport(github_response)
    monkeypatch.setattr(engine.httpx, "AsyncClient", lambda **_: async_client(transport=transport))
    response = browser.post(f"/api/profiles/{profile_id}/achievements", json={
        "title": "Учебный проект",
        "kind": "github",
        "proof_url_or_code": "https://github.com/student/course-project",
        "covered_topic_slugs": ["math_vi"],
    })
    assert response.status_code == 200
    result = response.json()
    achievement = result["achievement"]
    assert achievement["verification_status"] == "verified"
    assert {"python_basics", "web_html_css_js"} <= set(achievement["covered_topic_slugs"])
    assert "math_vi" not in achievement["covered_topic_slugs"]
    assert result["plan"]["id"] == plan["id"]

    saved = browser.get(f"/api/profiles/{profile_id}").json()
    step = next(step for step in saved["plan"]["steps"] if step["topic_slug"] == "python_basics")
    assert step["status"] == "done"
    assert step["covered_by_achievement"] == "Учебный проект"
    assert saved["achievements"][0]["id"] == achievement["id"]


def test_quiz_advice_cache_evicts_the_oldest_entry(browser, monkeypatch):
    assert browser.post("/api/auth/register", json={
        "email": "advice@example.org", "password": "journey-test-password",
    }).status_code == 200
    now = main.monotonic()
    old_key = ("school", (0, 0, 0))
    recent_key = ("school", (1, 1, 1))
    cache = {old_key: (now - 1, "Старый совет"), recent_key: (now + 100, "Недавний совет")}

    async def advice(**_context):
        return "Попробуй написать простую программу."

    monkeypatch.setattr(main, "LLM_AVAILABLE", True)
    monkeypatch.setattr(main, "QUIZ_ADVICE_CACHE_MAX", 2)
    monkeypatch.setattr(main, "quiz_advice_cache", cache)
    monkeypatch.setattr(main, "generate_soft_advice_llm", advice)
    response = browser.post("/api/quiz/evaluate", json={"answers": [3, 3, 3], "use_llm": True})
    assert response.status_code == 200
    assert response.json()["ai_tip"] == cache[("school", (3, 3, 3))][1]
    assert set(cache) == {recent_key, ("school", (3, 3, 3))}
