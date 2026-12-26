"""Settings, read from the environment or from a .env file at the root of the repository."""
import logging
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

SECTORS = ("btp", "trading", "general_sme", "fiduciaire")
AUDIENCES = ("consented", "company_addresses", "all")


class ConfigError(SystemExit):
    """Stops a script with a readable message instead of a stack trace."""


def get(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


def require(name: str) -> str:
    value = get(name)
    if not value:
        raise ConfigError(f"Missing setting: {name}. Fill it in .env (see .env.example).")
    return value


def flag(name: str) -> bool:
    return get(name, "false").lower() in ("1", "true", "yes", "on")


def setup_logging() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", stream=sys.stderr)
    # These print full web addresses, and some services put the API key in the address.
    for noisy in ("httpx", "httpcore", "httpx2", "httpcore2", "google_genai"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
