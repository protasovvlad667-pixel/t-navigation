import os
from ipaddress import ip_network
from pathlib import Path
from secrets import token_urlsafe
from urllib.parse import urlsplit

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

APP_ENV = os.getenv("APP_ENV", "development")
PRODUCTION = APP_ENV == "production"
PUBLIC_ORIGIN = os.getenv("PUBLIC_ORIGIN", "").rstrip("/")
APP_SECRET = os.getenv("APP_SECRET") or ("" if PRODUCTION else token_urlsafe(48))
DEMO_ENABLED = not PRODUCTION and os.getenv("DEMO_ENABLED", "true").lower() == "true"
DEMO_ADMIN_SECRET = os.getenv("DEMO_ADMIN_SECRET", "")
LLM_ENABLED = os.getenv("LLM_ENABLED", "false").lower() == "true"
LLM_BASE_URL = os.getenv("LLM_BASE_URL", "https://api.openai.com/v1")
LLM_API_KEY = os.getenv("LLM_API_KEY", "")
LLM_MODEL = os.getenv("LLM_MODEL", "gpt-5.4-mini")
LLM_CONFIGURED = bool(LLM_API_KEY and LLM_API_KEY != "your-api-key-here")
LLM_AVAILABLE = LLM_ENABLED and LLM_CONFIGURED

# TypeSafe AI (Jev) — System One decision model (0% ПДн: только обезличенный контекст и публичные источники)
TYPESAFE_ENABLED = os.getenv("TYPESAFE_ENABLED", "true").lower() == "true"
TYPESAFE_BASE_URL = os.getenv("TYPESAFE_BASE_URL", "https://api.typesafe.ai").rstrip("/")
TYPESAFE_API_KEY = os.getenv("TYPESAFE_API_KEY", "")
TYPESAFE_MODEL = os.getenv("TYPESAFE_MODEL", "jev-latest")
TYPESAFE_PROXY_URL = os.getenv("TYPESAFE_PROXY_URL", "")
TYPESAFE_DAILY_BUDGET = max(1, int(os.getenv("TYPESAFE_DAILY_BUDGET", "500")))
TYPESAFE_CONFIGURED = bool(TYPESAFE_API_KEY and TYPESAFE_API_KEY != "your-typesafe-api-key")
TYPESAFE_AVAILABLE = APP_ENV != "test" and TYPESAFE_ENABLED and TYPESAFE_CONFIGURED
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{BASE_DIR / 'tnavigation.db'}")

MONITOR_INTERVAL_SECONDS = max(0, int(os.getenv("MONITOR_INTERVAL_SECONDS", "21600")))
METRO_CHECK_INTERVAL_SECONDS = max(0, int(os.getenv("METRO_CHECK_INTERVAL_SECONDS", str(MONITOR_INTERVAL_SECONDS))))
TRUDVSEM_PROXY_URL = os.getenv("TRUDVSEM_PROXY_URL", "")
METRO_DNS_PROXY_CIDR = "" if PRODUCTION else os.getenv("METRO_DNS_PROXY_CIDR", "")
LOCAL_DNS_PROXY_SUBNET = ip_network(METRO_DNS_PROXY_CIDR) if METRO_DNS_PROXY_CIDR else None
if LOCAL_DNS_PROXY_SUBNET is not None and (
    LOCAL_DNS_PROXY_SUBNET.version != 4 or not LOCAL_DNS_PROXY_SUBNET.subnet_of(ip_network("198.18.0.0/15"))
):
    raise ValueError("METRO_DNS_PROXY_CIDR must be inside 198.18.0.0/15")
METRO_DIRECT_PROXY_URL = "" if PRODUCTION else os.getenv("METRO_DIRECT_PROXY_URL", "")
METRO_DIRECT_HOSTS = frozenset(host.strip().lower() for host in os.getenv("METRO_DIRECT_HOSTS", "").split(",") if host.strip())


def validate_config():
    if APP_ENV not in {"development", "production", "test"}:
        raise RuntimeError("Unknown APP_ENV")
    if not PRODUCTION:
        return
    if len(APP_SECRET) < 43 or len(set(APP_SECRET)) < 20:
        raise RuntimeError("Set APP_SECRET with secrets.token_urlsafe(48)")
    origin = urlsplit(PUBLIC_ORIGIN)
    if origin.scheme != "https" or not origin.hostname or origin.username or origin.path or origin.query or origin.fragment:
        raise RuntimeError("Set PUBLIC_ORIGIN to the HTTPS origin of the application")
    if not DATABASE_URL.startswith("postgresql+psycopg://"):
        raise RuntimeError("Production requires PostgreSQL via postgresql+psycopg://")
