"""Builds n8n/mosaid_pipeline.json from nodes.js and the shared writing rules.

  python -m n8n.build_workflow
"""
import json
import re

from common import copy_rules as rules
from common.config import ROOT
from common.normalize import COMPANY_LOCAL_PARTS, FREE_MAIL

TARGET = ROOT / "n8n" / "mosaid_pipeline.json"
CLAIM = """select c.*, coalesce((select jsonb_agg(jsonb_build_object('full_name', k.full_name, 'role', k.role,
  'email', k.email, 'email_status', k.email_status, 'phone', k.phone, 'linkedin_url', k.linkedin_url))
  from contacts k where k.company_id = c.id and not k.opted_out), '[]'::jsonb) as known_contacts
from claim_companies($1::integer, $2::text, $3::text, $4::text) c"""
FULLENRICH = "https://app.fullenrich.com/api/v2"


def shared_rules() -> str:
    data = {"systemPrompt": rules.SYSTEM_PROMPT, "schema": rules.DRAFT_SCHEMA, "banned": rules.BANNED,
            "allowedNumbers": rules.ALLOWED_NUMBERS, "optOut": rules.OPT_OUT, "team": rules.TEAM,
            "signature": rules.SIGNATURE, "intro": rules.INTRO, "whatsapp": rules.WHATSAPP_TEMPLATE,
            "emailMax": rules.EMAIL_MAX_WORDS, "whatsappMax": rules.WHATSAPP_MAX_WORDS,
            "subjectMax": rules.SUBJECT_MAX_CHARS, "freeMail": sorted(FREE_MAIL),
            "companyLocalParts": sorted(COMPANY_LOCAL_PARTS)}
    return f"const RULES = {json.dumps(data, ensure_ascii=False)};\n"


def code_parts() -> dict[str, str]:
    text = (ROOT / "n8n" / "nodes.js").read_text(encoding="utf-8")
    pieces = re.split(r"^// NODE: (.+)$", text, flags=re.M)[1:]
    return {name.strip(): body.strip() for name, body in zip(pieces[::2], pieces[1::2], strict=True)}


def build() -> dict:
    parts = code_parts()
    shared = shared_rules() + parts.pop("shared") + "\n\n"
    nodes, links = [], {}

    def node(name, kind, version, x, y, parameters, **extra):
        nodes.append({"id": f"mosaid-{len(nodes) + 1:02}", "name": name, "type": f"n8n-nodes-base.{kind}",
                      "typeVersion": version, "position": [x * 220, y * 180], "parameters": parameters, **extra})

    def code(name, x, y):
        node(name, "code", 2, x, y, {"mode": "runOnceForAllItems", "jsCode": shared + parts.pop(name)})

    def check(name, x, y, expression):
        node(name, "if", 2.2, x, y, {"conditions": {
            "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict", "version": 2},
            "combinator": "and", "conditions": [{
                "id": f"c{len(nodes)}", "leftValue": "={{ " + expression + " }}", "rightValue": "",
                "operator": {"type": "boolean", "operation": "true", "singleValue": True}}]}, "options": {}})

    def http(name, x, y, method, url, credential=None, body=None, headers=None, query=None, text=False, timeout=60000):
        # A web page answered with an error (404...) must count as empty, so pages do not get neverError.
        response = {"neverError": False, "responseFormat": "text", "outputPropertyName": "data"} if text \
            else {"neverError": True, "responseFormat": "json"}
        p = {"method": method, "url": url, "options": {
            "timeout": timeout, "response": {"response": response}, "redirect": {"redirect": {"maxRedirects": 5}},
            "batching": {"batch": {"batchSize": 1, "batchInterval": 300}}}}
        extra = {"onError": "continueRegularOutput"}
        if credential:
            kind, label = credential
            p |= ({"authentication": "predefinedCredentialType", "nodeCredentialType": kind} if kind == "anthropicApi"
                  else {"authentication": "genericCredentialType", "genericAuthType": kind})
            extra["credentials"] = {kind: {"id": "", "name": label}}
        if body:
            p |= {"sendBody": True, "contentType": "json", "specifyBody": "json", "jsonBody": body}
        for key, flag, values in (("headerParameters", "sendHeaders", headers), ("queryParameters", "sendQuery", query)):
            if values:
                p |= {flag: True, key: {"parameters": [{"name": k, "value": v} for k, v in values.items()]}}
        node(name, "httpRequest", 4.2, x, y, p, **extra)

    def link(source, *targets):
        """One target per output of the source node."""
        links[source] = {"main": [[{"node": t, "type": "main", "index": 0}] if t else [] for t in targets]}

    database = {"credentials": {"postgres": {"id": "", "name": "Outreach database"}}}
    fullenrich = ("httpHeaderAuth", "FullEnrich (Authorization: Bearer key)")

    node("Start by hand", "manualTrigger", 1, 0, 0, {})
    node("Every hour", "scheduleTrigger", 1.2, 0, 1,
         {"rule": {"interval": [{"field": "hours", "hoursInterval": 1}]}}, disabled=True)
    node("Settings", "set", 3.4, 1, 0, {"mode": "raw", "includeOtherFields": False, "options": {}, "jsonOutput": json.dumps({
        "how_many": 3, "city_key": "casablanca", "segment": "btp", "source": "",
        "sender_name": "Équipe Mosaid", "sender_company": "Mosaid", "claude_model": "claude-opus-5-6",
        "check_emails": True, "use_fullenrich": True, "fullenrich_checks": 3}, indent=2, ensure_ascii=False)})
    code("Check settings", 2, 0)
    node("Take next leads", "postgres", 2.5, 3, 0, {"operation": "executeQuery", "query": CLAIM, "options": {
        "queryReplacement": "={{ [$json.how_many, $json.city_key, $json.segment, $json.source] }}"}}, **database)
    node("One lead at a time", "splitInBatches", 3, 4, 0, {"batchSize": 1, "options": {}})
    code("Prepare lead", 5, 1)
    check("Has a website?", 6, 1, "!!$json.site")
    http("Read homepage", 7, 0, "GET", "={{ $json.site }}", text=True, timeout=15000,
         headers={"User-Agent": "Mozilla/5.0 (compatible; CompanyPageReader/1.0)", "Accept-Language": "fr,ar;q=0.8"})
    code("Find other pages", 8, 0)
    http("Read other pages", 9, 0, "GET", "={{ $json.url }}", text=True, timeout=15000,
         headers={"User-Agent": "Mozilla/5.0 (compatible; CompanyPageReader/1.0)", "Accept-Language": "fr,ar;q=0.8"})
    code("Collect text and emails", 10, 1)
    check("Emails to check?", 11, 1, "!!$json.email && $('Settings').first().json.check_emails")
    http("Check email", 12, 0, "GET", "https://api.millionverifier.com/api/v3/",
         credential=("httpQueryAuth", "MillionVerifier (query name: api)"),
         query={"email": "={{ $json.email }}", "timeout": "20"})
    code("Sort emails", 13, 1)
    check("Need FullEnrich?", 14, 1, "$json.enrich")
    check("Search for a manager?", 15, 0, "$json.search")
    http("Search managers", 16, -1, "POST", f"{FULLENRICH}/people/search", credential=fullenrich, body=(
        "={{ JSON.stringify({ current_company_domains: [{ value: $('Prepare lead').last().json.domain, exact_match: true, "
        "exclude: false }], current_position_titles: ['gérant', 'directeur général', 'PDG', 'CEO', 'fondateur', "
        "'directeur financier', 'DAF', 'comptable'].map(value => ({ value, exact_match: false, exclude: false })), "
        "limit: 2 }) }}"))
    code("Pick people", 17, 0)
    check("Someone found?", 18, 0, "$json.people.length > 0")
    http("Start FullEnrich", 19, -1, "POST", f"{FULLENRICH}/contact/enrich/bulk", credential=fullenrich,
         query={"silentFail": "true"}, body="={{ JSON.stringify($json.request) }}")
    code("Read job number", 20, -1)
    check("Job started?", 21, -1, "!!$json.enrichment_id")
    node("Wait for FullEnrich", "wait", 1.1, 22, -1, {"resume": "timeInterval", "amount": 45, "unit": "seconds"})
    http("Ask FullEnrich", 23, -1, "GET", FULLENRICH + "/contact/enrich/bulk/{{ $json.enrichment_id }}",
         credential=fullenrich)
    nodes[-1]["parameters"]["url"] = "=" + nodes[-1]["parameters"]["url"]
    code("Read answer", 24, -1)
    check("Finished?", 25, -1, "$json.done")
    code("Choose channel", 26, 1)
    check("Can be reached?", 27, 1, "$json.outreach_mode !== 'none'")
    code("Prepare AI request", 28, 0)
    http("Write with Claude", 29, 0, "POST", "https://api.anthropic.com/v1/messages",
         credential=("anthropicApi", "Claude (Anthropic)"), body="={{ JSON.stringify($json.request) }}", timeout=180000,
         headers={"anthropic-version": "2026-10-21", "anthropic-beta": "server-side-fallback-2026-07-01"})
    code("Check message", 30, 0)
    check("Write again?", 31, 0, "$json.retry")
    node("Save", "postgres", 2.5, 32, 1, {
        "operation": "executeQuery", "query": "select save_lead_result($1::jsonb) as status",
        "options": {"queryReplacement": "={{ [JSON.stringify($json.result || $json)] }}"}}, **database)
    if parts:
        raise SystemExit(f"nodes.js has parts that no node uses: {', '.join(parts)}")

    link("Start by hand", "Settings")
    link("Every hour", "Settings")
    link("Settings", "Check settings")
    link("Check settings", "Take next leads")
    link("Take next leads", "One lead at a time")
    link("One lead at a time", None, "Prepare lead")
    link("Prepare lead", "Has a website?")
    link("Has a website?", "Read homepage", "Collect text and emails")
    link("Read homepage", "Find other pages")
    link("Find other pages", "Read other pages")
    link("Read other pages", "Collect text and emails")
    link("Collect text and emails", "Emails to check?")
    link("Emails to check?", "Check email", "Sort emails")
    link("Check email", "Sort emails")
    link("Sort emails", "Need FullEnrich?")
    link("Need FullEnrich?", "Search for a manager?", "Choose channel")
    link("Search for a manager?", "Search managers", "Pick people")
    link("Search managers", "Pick people")
    link("Pick people", "Someone found?")
    link("Someone found?", "Start FullEnrich", "Choose channel")
    link("Start FullEnrich", "Read job number")
    link("Read job number", "Job started?")
    link("Job started?", "Wait for FullEnrich", "Choose channel")
    link("Wait for FullEnrich", "Ask FullEnrich")
    link("Ask FullEnrich", "Read answer")
    link("Read answer", "Finished?")
    link("Finished?", "Choose channel", "Wait for FullEnrich")
    link("Choose channel", "Can be reached?")
    link("Can be reached?", "Prepare AI request", "Save")
    link("Prepare AI request", "Write with Claude")
    link("Write with Claude", "Check message")
    link("Check message", "Write again?")
    link("Write again?", "Prepare AI request", "Save")
    link("Save", "One lead at a time")
    return {"name": "Mosaid outreach: enrich and draft", "nodes": nodes, "connections": links,
            # The Mosaid n8n stops any run after 5 minutes unless the workflow asks for more (10 at most).
            "settings": {"executionOrder": "v1", "executionTimeout": 600}, "active": False}


def render() -> str:
    return json.dumps(build(), ensure_ascii=False, indent=2) + "\n"


if __name__ == "__main__":
    TARGET.write_text(render(), encoding="utf-8")
    print(f"Written: {TARGET.relative_to(ROOT)}")
