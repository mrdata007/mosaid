import hashlib
import hmac
import json

import pytest
from fastapi.testclient import TestClient

from common import copy_rules, db
from outreach import reply_webhook, smartlead_sync, whatsapp_sender
from pipeline import emails, enrich_and_draft
from scrapers import apify_gmaps, csv_importer
from scripts import check_batch, consent


def place(title, **extra):
    return {"title": title, "city": "Casablanca", "countryCode": "MA", "categoryName": "Entreprise de construction",
            **extra}


PLACES = [
    place("Bati Atlas SARL", website="https://batiatlas.ma/", phoneUnformatted="+212522111111"),
    place("BATI ATLAS", phoneUnformatted="+212661000001"),                        # same name + city
    place("Sté Bati-Atlas Travaux", website="http://www.batiatlas.ma/contact"),   # same web domain
    place("Nomail TP", website="https://nomail.ma"),
    place("Mobile Seul", phoneUnformatted="+212661222222"),
    place("Rien Du Tout"),
    place("Fermée", permanentlyClosed=True),
    place("Autre Ville", city="Rabat"),
    place("Espagnole", countryCode="ES"),
]


def one(conn, sql, *args):
    return conn.execute(sql, args).fetchone()


@pytest.fixture
def batch(conn, fake, run):
    fake.places = PLACES
    out = run(apify_gmaps.main, "--segment", "btp", "--city", "Casablanca", "--limit", 50)
    assert "4 new, 2 already known, 3 skipped" in out
    out = run(enrich_and_draft.main, "--city", "casa", "--segment", "btp")
    assert "3 drafted, 1 unreachable" in out
    return fake


def test_from_google_maps_to_drafts(batch, conn, run):
    bati = one(conn, "select * from companies where domain = 'batiatlas.ma'")
    assert "45 ouvriers" in bati["scraped_text"] and "Menu" not in bati["scraped_text"]
    assert len(bati["scraped_text"]) <= 2000 and bati["outreach_mode"] == "email"
    saved = conn.execute("select email, email_status, role, is_company_address from contacts where email is not null "
                          "order by email").fetchall()
    assert [tuple(e.values()) for e in saved] == [
        ("contact@batiatlas.ma", "verified", "unknown", True), ("samira@nomail.ma", "verified", "gerant", False)]
    assert one(conn, "select outreach_mode m from companies where name = 'Mobile Seul'")["m"] == "whatsapp_only"
    assert one(conn, "select pipeline_status s from companies where name = 'Rien Du Tout'")["s"] == "unreachable"
    draft = one(conn, "select * from ai_classifications where company_id = %s", bati["id"])
    assert draft["personalized_email_body"].endswith("Répondez STOP pour ne plus recevoir nos messages.")
    assert copy_rules.word_count(draft["personalized_email_body"]) < 80 and draft["rule_violations"] == []
    assert len(batch.sent_to("api.anthropic.com")) == 6      # each lead: one refused draft, one good draft
    out = run(check_batch.main, "--city", "Casablanca", "--segment", "btp")
    assert "companies                 4" in out and "email can be sent now     1" in out
    # Nothing left to do: a second run spends nothing.
    before = len(batch.calls)
    assert "no new company" in run(enrich_and_draft.main, "--city", "casa")
    assert len(batch.calls) == before


def test_survives_a_database_that_drops_idle_connections(conn, fake, run, monkeypatch):
    def slow(step):
        def wrapped(*args):
            conn.execute("select pg_terminate_backend(pid) from pg_stat_activity "
                         "where datname = current_database() and pid <> pg_backend_pid()")
            return step(*args)
        return wrapped
    monkeypatch.setattr(apify_gmaps, "wait_for_run", slow(apify_gmaps.wait_for_run))
    monkeypatch.setattr(enrich_and_draft, "read_site", slow(enrich_and_draft.read_site))
    fake.places = PLACES[:1]
    assert "1 new" in run(apify_gmaps.main, "--segment", "btp", "--city", "Casablanca")
    assert "1 drafted" in run(enrich_and_draft.main)


def test_draft_that_stays_bad_is_held_back(conn, fake, run):
    fake.places, fake.llm_always_bad = PLACES[:1], True
    run(apify_gmaps.main, "--segment", "btp", "--city", "Casablanca")
    assert "1 needs_review" in run(enrich_and_draft.main)
    assert "0 approved" in run(check_batch.main, "--approve-clean")


def test_interrupted_batch_gives_leads_back(conn, fake, run, monkeypatch):
    fake.places = PLACES[:1]
    run(apify_gmaps.main, "--segment", "btp", "--city", "Casablanca")
    monkeypatch.setattr(enrich_and_draft, "read_site", lambda url: (_ for _ in ()).throw(KeyboardInterrupt()))
    with pytest.raises(KeyboardInterrupt):
        run(enrich_and_draft.main)
    assert one(conn, "select pipeline_status s, attempts a from companies") == {"s": "new", "a": 0}


def test_smartlead_sends_only_what_was_approved_and_allowed(batch, conn, run, monkeypatch):
    assert "\n0 leads would be sent" in run(smartlead_sync.main)
    assert "3 approved" in run(check_batch.main, "--approve-clean")
    assert "\n1 leads would be sent" in run(smartlead_sync.main)
    assert not batch.sent_to("smartlead")                           # still only a preview
    run(smartlead_sync.main, "--sector", "btp", "--send")
    lead = batch.sent_to("campaigns/101/leads")[0]["lead_list"][0]
    assert lead["email"] == "contact@batiatlas.ma"
    assert set(lead["custom_fields"]) == {"subject", "body", "sector", "language"}
    assert "<br>" in lead["custom_fields"]["body"] and "\n" not in lead["custom_fields"]["body"]
    assert one(conn, "select status, campaign_id from outreach_logs") == {"status": "queued", "campaign_id": "101"}
    assert "\n0 leads sent" in run(smartlead_sync.main, "--sector", "btp", "--send")     # never twice
    monkeypatch.setenv("EMAIL_AUDIENCE", "all")
    assert "samira@nomail.ma" in run(smartlead_sync.main)           # the owner's own choice


def test_whatsapp_needs_an_agreement(batch, conn, run):
    run(check_batch.main, "--approve-clean")
    assert "0 to send" in run(whatsapp_sender.main, "--send")
    run(consent.main, "--phone", "0661222222", "--whatsapp", "--source", "appel")
    assert "1 to send" in run(whatsapp_sender.main)
    assert not batch.sent_to("graph.facebook.com")
    batch.whatsapp_error = 132001                                   # template missing: keep the person for later
    with pytest.raises(SystemExit):
        run(whatsapp_sender.main, "--send")
    assert not one(conn, "select 1 from outreach_logs")
    batch.whatsapp_error = None
    assert "1 sent" in run(whatsapp_sender.main, "--send")
    sent = batch.sent_to("graph.facebook.com/v26.0/555/messages")[-1]
    assert sent["to"] == "212661222222" and sent["template"]["name"] == "mosaid_intro_fr"
    assert [p["text"] for p in sent["template"]["components"][0]["parameters"]][0] == "Mobile Seul"
    assert "0 to send" in run(whatsapp_sender.main, "--send")


@pytest.fixture
def web(conn, fake):
    with TestClient(reply_webhook.app) as client:
        yield client


def lead_in_campaign(conn, email="contact@a.ma", phone="0661333333"):
    company_id, _ = db.upsert_company(conn, db.Lead(name="Alpha", source="directory", city="Rabat", phone=phone,
                                                    contacts=[{"email": email}, {"email": "autre@a.ma"}]))
    contact = one(conn, "select id from contacts where email = %s", email)["id"]
    conn.execute("insert into outreach_logs (contact_id, channel, campaign_id, status) values (%s, 'email', '101', 'queued')",
                 (contact,))
    return contact


def smartlead_event(web, **event):
    return web.post("/webhooks/smartlead?token=hook-token", json={"campaign_id": 101, "to_email": "contact@a.ma", **event})


def test_email_replies(web, conn, fake):
    lead_in_campaign(conn)
    assert web.post("/webhooks/smartlead?token=wrong", json={}).status_code == 401
    assert web.post("/webhooks/smartlead", json={}).status_code == 401
    smartlead_event(web, event_type="EMAIL_SENT", message_id="m1")
    assert one(conn, "select status s, sent_at is not null t from outreach_logs") == {"s": "sent", "t": True}
    reply = {"event_type": "EMAIL_REPLY", "time_replied": "2027-01-05", "reply_body":
             "<div>Oui, envoyez</div><blockquote>Bonjour. Répondez STOP pour ne plus recevoir nos messages.</blockquote>"}
    for _ in range(2):  # Smartlead may deliver the same event twice
        assert smartlead_event(web, **reply).status_code == 200
    assert one(conn, "select count(*) n, max(body) b, max(category) c from replies") == {
        "n": 1, "b": "Oui, envoyez", "c": "interested"}
    assert one(conn, "select status s, reply_category c from outreach_logs") == {"s": "replied", "c": "interested"}
    assert not one(conn, "select 1 from contacts where opted_out")
    assert web.get("/replies").status_code == 401
    admin = {"Authorization": "Bearer admin"}
    waiting = web.get("/replies", headers=admin).json()
    assert waiting[0]["suggested_reply"].startswith("Avec plaisir")
    done = web.post(f"/replies/{waiting[0]['id']}/approve", headers=admin, json={"text": "D'accord"}).json()
    assert done == {"ok": True, "sent": False, "to": "contact@a.ma", "text": "D'accord"}
    assert web.post(f"/replies/{waiting[0]['id']}/approve", headers=admin, json={}).status_code == 409


def test_stop_blocks_the_whole_company_for_good(web, conn, fake, monkeypatch):
    lead_in_campaign(conn)
    monkeypatch.setattr(reply_webhook.llm, "triage_reply", lambda *a: pytest.fail("STOP must not need the AI"))
    smartlead_event(web, event_type="EMAIL_REPLY", reply_body="STOP", time_replied="1")
    assert one(conn, "select bool_and(opted_out) o from contacts")["o"]
    assert one(conn, "select status s, reply_category c from outreach_logs") == {"s": "unsubscribed", "c": "unsubscribe"}
    assert fake.sent_to("add-domain-block-list") == [{"domain_block_list": ["autre@a.ma", "contact@a.ma"]}]
    assert any("leads/77/unsubscribe" in where for _, where, _ in fake.calls)
    # Deleting and importing again does not bring the person back.
    conn.execute("delete from companies")
    lead_in_campaign(conn)
    assert one(conn, "select bool_and(opted_out) o from contacts")["o"]


def test_ai_can_also_recognise_a_refusal(web, conn, fake):
    lead_in_campaign(conn)
    fake.triage = {"category": "unsubscribe", "suggested_reply": ""}
    smartlead_event(web, event_type="EMAIL_REPLY", reply_body="Laissez moi tranquille", time_replied="1")
    assert one(conn, "select bool_and(opted_out) o from contacts")["o"]


def test_reply_is_kept_when_the_ai_is_down(web, conn, fake, monkeypatch):
    lead_in_campaign(conn)
    real = reply_webhook.llm.triage_reply

    def down(*_):
        raise reply_webhook.llm.LlmError("down")
    monkeypatch.setattr(reply_webhook.llm, "triage_reply", down)
    assert smartlead_event(web, event_type="EMAIL_REPLY", reply_body="Combien ?", time_replied="1").status_code == 200
    assert one(conn, "select category c, error e from replies") == {"c": None, "e": "down"}
    monkeypatch.setattr(reply_webhook.llm, "triage_reply", real)
    assert reply_webhook.sort_waiting() == 1
    assert one(conn, "select category c from replies")["c"] == "interested"


def test_bounce_and_unsubscribe_events(web, conn, fake):
    lead_in_campaign(conn)
    smartlead_event(web, event_type="EMAIL_BOUNCE")
    assert one(conn, "select email_status s from contacts where email = 'contact@a.ma'")["s"] == "invalid"
    web.post("/webhooks/smartlead?token=hook-token", json={"event_type": "LEAD_UNSUBSCRIBED", "lead_email": "autre@a.ma"})
    assert one(conn, "select bool_and(opted_out) o from contacts")["o"]


def meta(web, value, secret="app-secret"):
    body = json.dumps({"object": "whatsapp_business_account", "entry": [{"changes": [{"value": value}]}]}).encode()
    signature = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return web.post("/webhooks/whatsapp", content=body, headers={"X-Hub-Signature-256": signature})


def test_whatsapp_webhook(web, conn, fake):
    lead_in_campaign(conn)
    params = {"hub.mode": "subscribe", "hub.verify_token": "verify", "hub.challenge": "42"}
    assert web.get("/webhooks/whatsapp", params=params).text == "42"
    assert web.get("/webhooks/whatsapp", params={**params, "hub.verify_token": "x"}).status_code == 403
    message = {"messages": [{"id": "wamid.1", "from": "212661333333", "type": "text", "text": {"body": "C'est quoi ?"}}]}
    assert meta(web, message, secret="wrong").status_code == 401
    assert meta(web, message).status_code == 200
    reply = one(conn, "select * from replies")
    assert reply["contact_id"] and reply["approval_status"] == "pending"
    done = web.post(f"/replies/{reply['id']}/approve", headers={"Authorization": "Bearer admin"}, json={}).json()
    assert done["sent"] and fake.sent_to("graph.facebook.com")[0]["text"]["body"].startswith("Avec plaisir")
    meta(web, {"messages": [{"id": "wamid.2", "from": "212661333333", "type": "button", "button": {"text": "Stop"}}]})
    assert one(conn, "select bool_and(opted_out) o from contacts")["o"]
    assert fake.sent_to("add-domain-block-list")                    # a WhatsApp STOP also stops the emails


def test_whatsapp_preference_stop(web, conn, fake):
    lead_in_campaign(conn)
    meta(web, {"user_preferences": [{"wa_id": "212661333333", "category": "marketing_messages", "value": "stop"}]})
    assert one(conn, "select bool_and(opted_out) o from contacts")["o"]


def test_csv_import(conn, fake, run, tmp_path):
    apollo = tmp_path / "apollo.csv"
    apollo.write_text(
        "First Name,Last Name,Title,Company Name,Email,Email Status,# Employees,Industry,Person Linkedin Url,Website,"
        "Company City,Corporate Phone\n"
        "Karim,Tazi,CFO,Delta Trading,k.tazi@delta.ma,Verified,25,wholesale,http://linkedin.com/in/k,http://delta.ma,"
        "Casablanca,'+212 522 33 44 55\n"
        "Leila,Amrani,Owner,Delta Trading,,,25,wholesale,http://linkedin.com/in/l,http://delta.ma,Casablanca,\n",
        encoding="utf-8")
    assert "Nothing was saved" in run(csv_importer.main, apollo, "--source", "apollo", "--dry-run")
    assert not one(conn, "select 1 from companies")
    assert "1 new, 1 merged" in run(csv_importer.main, apollo, "--source", "apollo")
    assert "0 new, 2 merged" in run(csv_importer.main, apollo, "--source", "apollo")
    assert one(conn, "select phone p, employee_count e from companies") == {"p": "+212522334455", "e": 25}
    people = conn.execute("select full_name, role, email_status from contacts order by id").fetchall()
    assert [tuple(p.values()) for p in people] == [("Karim Tazi", "daf", "verified"),
                                                   ("Leila Amrani", "gerant", "unverified")]
    winners = tmp_path / "pv.csv"
    winners.write_bytes("Attributaire;Objet du marché;Ville;Téléphone;N° ICE\n"
                        "STE ROUTES DU SUD SARL;Aménagement de la route;Agadir;0661 44 55 66;001234567000089\n"
                        "Routes du Sud;Voirie;AGADIR;;\n;vide;;;\n".encode("cp1252"))
    assert "1 new, 1 merged into known companies, 1 skipped" in run(csv_importer.main, winners, "--source",
                                                                    "marchespublics")
    row = one(conn, "select * from companies where source = 'marchespublics'")
    assert row["ice_number"] == "001234567000089" and row["whatsapp_valid"] and row["segment_hint"] == "btp"
    assert row["source_notes"].startswith("Aménagement")


def test_two_ice_numbers_are_two_companies(conn):
    common = {"source": "directory", "city": "Rabat", "phone": "0522000000"}
    first = db.upsert_company(conn, db.Lead(name="Un", ice_number="1" * 15, **common))
    second = db.upsert_company(conn, db.Lead(name="Deux", ice_number="2" * 15, **common))
    assert (first[1], second[1]) == ("new", "new") and first[0] != second[0]


def test_public_keys_cannot_read_the_tables(conn):
    open_tables = conn.execute("""select relname from pg_class where relnamespace = 'public'::regnamespace
                                  and relkind = 'r' and not relrowsecurity""").fetchall()
    assert open_tables == []


def test_hunter_answers(fake):
    fake.hunter_status = {
        "a@a.ma": (200, {"data": {"status": "accept_all"}}), "b@a.ma": (200, {"data": {"status": "invalid"}}),
        "c@gmail.com": (200, {"data": {"status": "webmail", "smtp_check": True}}),
        "d@gmail.com": (200, {"data": {"status": "webmail", "smtp_check": False}}),
        "slow@a.ma": (202, {}), "asked-to-stop@a.ma": (451, {"errors": []})}
    assert {e: emails.verify(e) for e in [*fake.hunter_status, "ok@a.ma"]} == {
        "a@a.ma": "catchall", "b@a.ma": "invalid", "c@gmail.com": "verified", "d@gmail.com": "unverified",
        "slow@a.ma": "unverified", "asked-to-stop@a.ma": "invalid", "ok@a.ma": "verified"}


def test_hunter_prefers_shared_addresses_and_completes_known_people(fake):
    company = {"id": 1, "domain": "nomail.ma"}
    fake.known_emails.append({"value": "Contact@nomail.ma", "type": "generic", "position": None})
    found = emails.find_contacts(company, [])
    assert [(c["email"], c["role"], c["is_company_address"]) for c in found] == [
        ("contact@nomail.ma", "unknown", True), ("samira@nomail.ma", "gerant", False)]
    assert [c["email"] for c in emails.find_contacts(company, [{"email": "contact@nomail.ma"}])] == ["samira@nomail.ma"]
    person = {"email": None, "full_name": "Omar Tazi", "role": "daf", "linkedin_url": None}
    assert [(c["email"], c["role"]) for c in emails.find_contacts(company, [person])] == [("omar@nomail.ma", "daf")]


def test_hunter_without_credits_stops_asking(fake):
    fake.hunter_error = 402
    leads = [{"company": {"id": i, "domain": "nomail.ma"}, "known": []} for i in range(20)]
    assert emails.enrich(leads) == {}
    assert len(fake.calls) <= 4
    assert emails.verify("x@a.ma") == "unverified" and len(fake.calls) <= 4
