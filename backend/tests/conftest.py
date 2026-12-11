"""Гарантирует изолированную тестовую среду до импорта любого модуля app."""
import os

os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("DEMO_ENABLED", "true")
os.environ.setdefault("DEMO_ADMIN_SECRET", "test-demo-admin-key")
os.environ.setdefault("MONITOR_INTERVAL_SECONDS", "0")
os.environ.setdefault("LLM_ENABLED", "false")
os.environ.setdefault("TYPESAFE_ENABLED", "false")
os.environ.setdefault("DATABASE_URL", "sqlite:///./test_tnavigation.db")
