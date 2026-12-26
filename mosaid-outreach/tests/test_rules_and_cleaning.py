import json
import re
import shutil
import subprocess

import pytest

from common import copy_rules as rules
from common import normalize as n
from outreach.reply_text import clean_reply, is_stop
from pipeline.website import is_public_address
from tests.fake_services import GOOD

FACTS = "Name: Bati Atlas\nWebsite text: 45 ouvriers"
AR = {"sector": "trading", "language": "ar", "pain_point_angle": "Stock", "email_subject": "تتبع المخزون",
      "email_body": "السلام عليكم،\n\nأنتم توزعون مواد البناء في طنجة. تتبع المخزون بين المستودعات صعب.\n\n"
                    "Mosaid يجمع المخزون و LCN في مكان واحد.\n\nهل أرسل لكم فيديو من دقيقتين؟",
      "whatsapp_msg": "هل تتابعون المخزون و LCN على Excel؟"}
# (what is changed in a good draft, the rule it must break)
CASES = [
    ({}, None),
    ({"email_body": GOOD["email_body"] + " 😀 ?"}, "email:emoji"),
    ({"email_body": "Bonjour — une question ?"}, "email:long_dash"),
    ({"email_body": "Bonjour - une question ?"}, "email:dash_as_punctuation"),
    ({"email_body": "Bonjour,\n- un\n- deux ?"}, "email:dash_as_punctuation"),
    ({"email_body": "J’espère que vous allez bien. Une question ?"}, "email:stock_opener"),
    ({"email_body": "Dans le monde d'aujourd'hui, une question ?"}, "email:stock_opener"),
    ({"email_body": "Révolutionnez votre gestion. Ça vous dit ?"}, "email:sales_talk"),
    ({"email_body": "Un outil certifié. Ça vous dit ?"}, "email:forbidden_claim"),
    ({"email_body": "Un outil agréé. Ça vous dit ?"}, "email:forbidden_claim"),
    ({"email_body": "Voir calendly.com/moi ?"}, "email:link"),
    ({"email_body": "Bonjour [Nom], ça vous dit ?"}, "email:placeholder"),
    ({"email_body": "Déjà 300 clients. Ça vous dit ?"}, "email:number_not_in_facts"),
    ({"email_body": "Dites oui."}, "email:must_end_with_question"),
    ({"email_body": "mot " * 75 + "?"}, "email:too_long"),
    ({"email_body": ""}, "email:empty"),
    ({"email_subject": "Re: votre demande"}, "subject:fake_reply"),
    ({"email_subject": "x" * 61}, "subject:too_long"),
    ({"whatsapp_msg": "mot " * 30 + "?"}, "whatsapp:too_long"),
    ({"language": "ar"}, "email:wrong_language"),
    (AR, None),
    ({**AR, "email_body": "نأمل أن تكونوا بخير. هل يهمكم؟"}, "email:stock_opener"),
    ({**AR, "email_body": "لدينا ٣٠٠ زبون. هل يهمكم؟"}, "email:number_not_in_facts"),
    ({"email_body": "Vos 45 ouvriers, la retenue de garantie et les sous-traitants. On en parle ?"}, None),
]


def check(draft):
    return rules.check_draft(draft, FACTS, "Bati Atlas", "Yassine", "Mosaid")


@pytest.mark.parametrize("change,expected", CASES)
def test_copy_rules(change, expected):
    broken = check({**GOOD, **change})
    assert broken == [] if expected is None else expected in broken


def test_email_limits_are_strict_and_opt_out_is_last():
    fixed = rules.word_count(rules.finish_email("", "fr", "Yassine", "Mosaid"))
    longest = " ".join(["mot"] * (79 - fixed)) + " ?"
    assert "email:too_long" not in check({**GOOD, "email_body": longest})
    assert "email:too_long" in check({**GOOD, "email_body": "mot " + longest})
    for language in ("fr", "ar"):
        assert rules.finish_email("x", language, "Y", "M").endswith(rules.OPT_OUT[language])


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_n8n_checks_give_the_same_answers_as_python():
    from n8n.build_workflow import code_parts, shared_rules
    drafts = [{**GOOD, **c} for c, _ in CASES]
    script = (shared_rules() + code_parts()["shared"] + f"""
const cases = {json.dumps(drafts)};
console.log(JSON.stringify(cases.map((d) => checkDraft(d, {json.dumps(FACTS)}, 'Bati Atlas', 'Yassine', 'Mosaid'))));""")
    out = subprocess.run(["node", "-"], input=script, capture_output=True, text=True, check=True).stdout
    assert json.loads(out) == [check(d) for d in drafts]


def test_n8n_file_is_up_to_date():
    from n8n.build_workflow import TARGET, render
    assert TARGET.read_text(encoding="utf-8") == render(), "run: python -m n8n.build_workflow"


@pytest.mark.parametrize("text,expected", [
    ("0661-23-45-67", ["+212661234567"]), ("+212 (0)6 61 23 45 67", ["+212661234567"]),
    ("00212522123456", ["+212522123456"]), ("661234567", ["+212661234567"]), ("0522 12 34 56 / 06 61 23 45 67",
     ["+212661234567", "+212522123456"]), ("+33 6 12 34 56 78", []), ("", []), ("+212 661 234 567", ["+212661234567"]),
])
def test_phones(text, expected):
    assert n.moroccan_phones(text) == expected


def test_names_cities_sites():
    assert n.name_key("Sté BATI-ATLAS S.A.R.L AU") == n.name_key("Bati Atlas sarl")
    assert n.clean_city("Tangier") == n.clean_city("طنجة") == ("Tanger", "tanger")
    assert n.clean_city("أكادير")[0] == "Agadir" and n.clean_city("FES")[0] == "Fès"
    assert n.clean_website("www.BatiAtlas.ma/fr") == ("https://www.batiatlas.ma/fr", "batiatlas.ma")
    assert n.clean_website("https://www.facebook.com/x") == (None, None)
    assert n.clean_website("http://127.0.0.1/") == (None, None)
    assert n.is_company_address("contact@a.ma") and not n.is_company_address("contact@gmail.com")
    assert not n.is_company_address("s.alaoui@a.ma")


@pytest.mark.parametrize("url", ["http://127.0.0.1/", "http://localhost/", "http://10.0.0.1/", "ftp://x.ma/",
                                 "http://169.254.169.254/latest"])
def test_private_addresses_are_refused(url):
    assert not is_public_address(url)


QUOTE = "Le lun. 5 janv. 2027 à 10:12, Yassine <y@mosaid-app.ma> a écrit :\n> Bonjour\n> " + rules.OPT_OUT["fr"]


@pytest.mark.parametrize("text,stop", [
    ("STOP", True), ("stop svp.", True), ("Bonjour, STOP merci", True), ("توقف", True),
    ("Merci de ne plus recevoir vos messages", True), ("Veuillez me désabonner", True), ("please remove me", True),
    ("Ne me contactez plus", True), ("Oui envoyez la vidéo\n\n" + QUOTE, False), (f"Intéressé\n{QUOTE}", False),
    ("<div>Oui</div><div class='gmail_quote'>" + rules.OPT_OUT["fr"] + "</div>", False),
    ("<p>Stop</p><blockquote>Bonjour</blockquote>", True), ("Non stop depuis 2 ans on utilise Excel", False),
    ("On a un stop de chantier, rappelez en mars", False), ("نعم أرسل الفيديو", False),
    ("Oui\n\nDe : Yassine <y@m.ma>\nEnvoyé : lundi\n" + rules.OPT_OUT["fr"], False),
])
def test_stop_is_read_only_in_the_persons_own_words(text, stop):
    assert is_stop(clean_reply(text)) is stop
    assert not re.search("ne plus recevoir nos messages", clean_reply(text))


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_n8n_reads_addresses_without_the_url_object():
    from n8n.build_workflow import code_parts, shared_rules
    script = shared_rules() + code_parts()["shared"] + """
globalThis.URL = undefined;   // as inside n8n
const base = 'https://www.a.ma/fr/index.html';
console.log(JSON.stringify([
  ...['http://localhost/', 'http://127.0.0.1/', 'http://169.254.169.254/x', 'ftp://a.ma', 'http://db.internal/', '']
    .map((u) => parseUrl(u)),
  ...['/about?x=1#y', 'contact.php', './contact', '//a.ma/z', 'mailto:x@a.ma', 'https://b.ma']
    .map((l) => resolveUrl(l, base)?.href ?? null)]));"""
    out = subprocess.run(["node", "-"], input=script, capture_output=True, text=True, check=True).stdout
    assert json.loads(out) == [None] * 6 + ["https://www.a.ma/about?x=1", "https://www.a.ma/fr/contact.php",
                                            "https://www.a.ma/fr/contact", "https://a.ma/z", None, "https://b.ma/"]


def test_signed_by_the_team_or_by_a_person():
    assert rules.finish_email("Bonjour", "fr", "équipe Mosaid", "Mosaid").split("\n")[2:4] == ["Équipe Mosaid", ""]
    assert rules.finish_email("Bonjour", "fr", "Yassine", "Mosaid").split("\n")[2:4] == ["Yassine", "Mosaid"]
    assert "ici l'équipe Mosaid, logiciel" in rules.render_whatsapp("Ça va ?", "fr", "Bati", "Équipe Mosaid", "Mosaid")
    assert "معكم فريق Mosaid، برنامج" in rules.render_whatsapp("نعم؟", "ar", "Bati", "Équipe Mosaid", "Mosaid")
    assert "ici Yassine de Mosaid, logiciel" in rules.render_whatsapp("Ça va ?", "fr", "Bati", "Yassine", "Mosaid")


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_n8n_signs_the_same_way():
    from n8n.build_workflow import code_parts, shared_rules
    cases = [(lang, name) for lang in ("fr", "ar") for name in ("Équipe Mosaid", "l’équipe Mosaid", "Yassine")]
    script = shared_rules() + code_parts()["shared"] + f"""
console.log(JSON.stringify({json.dumps(cases)}.map(([l, n]) =>
  [finishEmail('x', l, n, 'Mosaid'), renderWhatsapp('y', l, 'Bati', n, 'Mosaid')])));"""
    out = subprocess.run(["node", "-"], input=script, capture_output=True, text=True, check=True).stdout
    assert json.loads(out) == [[rules.finish_email("x", lang, name, "Mosaid"),
                                rules.render_whatsapp("y", lang, "Bati", name, "Mosaid")] for lang, name in cases]


NAMES = {"Edimab | Entreprise Générale de Bâtiment": "Edimab", "BARAE BATI SARL (TRAVAUX DE BÂTIMENT)": "BARAE BATI SARL",
         "SKALLITEK CONSTRUCTION - Entreprise Constructeur de Villas": "SKALLITEK CONSTRUCTION",
         "Société Internationale de Travaux et de Bâtiment": "Société Internationale de Travaux",
         "Al-Omrane": "Al-Omrane", "(BTP) Atlas": "(BTP) Atlas", "شركة البناء": "شركة البناء"}
EMAILS = {"johnedoe@gmail.com": False, "john.doe@gmail.com": False, "votre-email@gmail.com": False,
          "contact@a.ma": True, "doe.travaux@gmail.com": True, "johnny@a.ma": True}


def test_long_names_and_sample_emails():
    from pipeline.website import NOT_EMAIL
    assert {name: rules.short_company(name) for name in NAMES} == NAMES
    assert {e: not NOT_EMAIL.search(e) for e in EMAILS} == EMAILS


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_n8n_long_names_and_sample_emails():
    from n8n.build_workflow import code_parts, shared_rules
    script = shared_rules() + code_parts()["shared"] + f"""
console.log(JSON.stringify([{json.dumps(list(NAMES))}.map(shortCompany),
  {json.dumps(list(EMAILS))}.map((e) => pageEmails(e, 'a.ma').length === 1)]));"""
    out = subprocess.run(["node", "-"], input=script, capture_output=True, text=True, check=True).stdout
    assert json.loads(out) == [list(NAMES.values()), list(EMAILS.values())]
