import os

import httpx
import httpx2
import psycopg
import pytest
from psycopg.rows import dict_row

DATABASE = os.environ.get("TEST_DATABASE_URL", "postgresql://postgres@localhost:5432/outreach_test")
if "test" not in DATABASE.rsplit("/", 1)[-1]:
    raise SystemExit("TEST_DATABASE_URL must point to a database with 'test' in its name: the tests empty it.")
SETTINGS = {
    "DATABASE_URL": DATABASE, "SENDER_NAME": "Yassine", "SENDER_COMPANY": "Mosaid", "APIFY_TOKEN": "k",
    "FULLENRICH_API_KEY": "k", "MILLIONVERIFIER_API_KEY": "k", "ANTHROPIC_API_KEY": "k", "LLM_PROVIDER": "claude",
    "CLAUDE_MODEL": "claude-opus-5-6", "SMARTLEAD_API_KEY": "k", "SMARTLEAD_CAMPAIGN_BTP": "101",
    "SMARTLEAD_BODY_FORMAT": "html", "EMAIL_AUDIENCE": "company_addresses", "ENRICH_EVEN_IF_COMPANY_EMAIL": "false",
    "WHATSAPP_TOKEN": "k", "WHATSAPP_PHONE_NUMBER_ID": "555", "WHATSAPP_APP_SECRET": "app-secret",
    "WHATSAPP_VERIFY_TOKEN": "verify", "WHATSAPP_API_VERSION": "v26.0", "WHATSAPP_DAILY_CAP": "50",
    "WHATSAPP_TEMPLATE_FR": "mosaid_intro_fr", "WHATSAPP_TEMPLATE_AR": "mosaid_intro_ar",
    "SMARTLEAD_WEBHOOK_TOKEN": "hook-token", "SMARTLEAD_WEBHOOK_SECRET": "", "ADMIN_TOKEN": "admin",
}
os.environ.update(SETTINGS)  # before the code is imported, so a real .env can never be used by a test

from common import http, llm  # noqa: E402
from pipeline import emails, website  # noqa: E402
from tests.fake_services import Fake  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def schema():
    from scripts.init_db import main
    main()
    main()  # running it twice must be harmless


@pytest.fixture
def conn():
    with psycopg.connect(DATABASE, row_factory=dict_row, autocommit=True) as c:
        c.execute("truncate companies, contacts, ai_classifications, outreach_logs, replies, suppressions cascade")
        yield c


@pytest.fixture
def fake(monkeypatch):
    services = Fake()

    def respond(module):
        def handler(request):
            status, kind, text = services.handle(request.method, str(request.url), request.content)
            return module.Response(status, headers={"content-type": kind}, content=text.encode())
        return module.MockTransport(handler)

    import anthropic
    monkeypatch.setattr(http, "_client", httpx.Client(transport=respond(httpx)))
    real = httpx.Client
    monkeypatch.setattr(website.httpx, "Client", lambda **kw: real(transport=respond(httpx), **kw))
    monkeypatch.setattr(website, "is_public_address", lambda url: True)
    claude = anthropic.Anthropic(api_key="k", max_retries=0, http_client=httpx2.Client(transport=respond(httpx2)))
    monkeypatch.setattr(llm, "_claude", lambda: claude)
    monkeypatch.setattr(emails.time, "sleep", lambda s: None)
    monkeypatch.setattr(http.Retrying, "sleep", staticmethod(lambda s: None), raising=False)
    return services


@pytest.fixture
def run(monkeypatch, capsys):
    """Runs a script's main() with arguments and returns what it printed."""
    def go(main, *args):
        monkeypatch.setattr("sys.argv", ["script", *map(str, args)])
        main()
        return capsys.readouterr().out
    return go
