"""Finds a working email with Hunter (hunter.io), cheapest step first:

1. addresses shown on the company website, tested by Hunter (half a credit each)
2. people already known from a CSV by name or LinkedIn, completed by Hunter (1 credit when found)
3. addresses Hunter knows for that web domain (1 credit): contact@ first, then the managers
"""
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from common.config import flag, get
from common.http import ApiError, request_json
from common.normalize import clean_email, is_company_address, role_from_title

log = logging.getLogger(__name__)
HUNTER = "https://api.hunter.io/v2"
VERIFIER_STATUS = {"valid": "verified", "accept_all": "catchall", "invalid": "invalid", "disposable": "invalid"}
MAX_FOUND = 3
CHECK_TRIES = 4
_stopped = threading.Event()  # the key or the credits were refused: no use asking again in this run


def _hunter(path: str, params: dict) -> dict:
    """Returns Hunter's data, or {} when it has none. The key travels in a header, never in the address."""
    key = get("HUNTER_API_KEY")
    if not key or _stopped.is_set():
        return {}
    try:
        return request_json("GET", f"{HUNTER}/{path}", headers={"X-API-KEY": key}, params=params,
                            attempts=2).get("data") or {}
    except ApiError as e:
        if e.status in (401, 402, 429):
            _stopped.set()
            log.error("Hunter refused (key or credits). Going on without it: %s", e)
        elif e.status == 451:  # this person asked Hunter to stop the use of their data: never contact them
            return {"status": "invalid"}
        else:
            log.warning("Hunter: %s", e)
        return {}


def verify(email: str) -> str:
    for attempt in range(CHECK_TRIES):
        answer = _hunter("email-verifier", {"email": email})
        if answer.get("status"):
            if answer["status"] == "webmail":  # Gmail, Yahoo...: good only if the mailbox answered
                return "verified" if answer.get("smtp_check") else "unverified"
            return VERIFIER_STATUS.get(answer["status"], "unverified")
        if not get("HUNTER_API_KEY") or _stopped.is_set():
            break
        if attempt < CHECK_TRIES - 1:
            time.sleep(5)  # Hunter is still checking
    return "unverified"


def website_contacts(emails: list[str]) -> list[dict]:
    return [{"email": e, "email_status": verify(e), "email_source": "website",
             "is_company_address": is_company_address(e), "role": "unknown"} for e in emails]


def needs_enrichment(contacts: list[dict]) -> bool:
    good = [c for c in contacts if c.get("email") and c["email_status"] == "verified"]
    return not good or (flag("ENRICH_EVEN_IF_COMPANY_EMAIL") and all(c["is_company_address"] for c in good))


def _find_known_people(company: dict, known: list[dict]) -> list[dict]:
    found = []
    for c in known:
        name, linkedin = (c.get("full_name") or "").strip(), c.get("linkedin_url")
        if c.get("email") or not (linkedin or (company["domain"] and " " in name)):
            continue
        params = {"domain": company["domain"], "full_name": name} if company["domain"] and " " in name \
            else {"linkedin_handle": linkedin}
        answer = _hunter("email-finder", params)
        if answer.get("email"):
            found.append({"email": answer["email"], "full_name": name, "role": c["role"], "linkedin_url": linkedin or ""})
        if len(found) == 2:
            break
    return found


def _search_domain(company: dict) -> list[dict]:
    answer = _hunter("domain-search", {"domain": company["domain"], "limit": 10})
    shared, managers = [], []
    for e in answer.get("emails") or []:
        email = clean_email(e.get("value"))
        if not email:
            continue
        if is_company_address(email):
            shared.append({"email": email, "role": "unknown"})
        elif (role := role_from_title(e.get("position"))) != "unknown":
            managers.append({"email": email, "role": role, "linkedin_url": e.get("linkedin") or "",
                             "full_name": " ".join(filter(None, (e.get("first_name"), e.get("last_name"))))})
    return (shared[:2] + managers)[:MAX_FOUND]


def find_contacts(company: dict, known: list[dict]) -> list[dict]:
    """Looks for new addresses of one company and tests each one. `known` are its contacts so far."""
    have = {c["email"] for c in known if c.get("email")}
    found = _find_known_people(company, known)
    if not found and company["domain"]:
        found = _search_domain(company)
    contacts = []
    for c in found:
        email = clean_email(c["email"])
        if email and email not in have:
            have.add(email)
            contacts.append({**c, "email": email, "email_status": verify(email), "email_source": "hunter",
                             "is_company_address": is_company_address(email)})
    return contacts


def enrich(leads: list[dict]) -> dict[int, list[dict]]:
    """leads = [{company, known contacts, contacts found}]. Returns {company id: new contacts}. Pays Hunter credits."""
    if not get("HUNTER_API_KEY"):
        log.warning("HUNTER_API_KEY is empty: only emails shown on websites are used, and nobody checks them")
        return {}
    with ThreadPoolExecutor(4) as pool:
        results = pool.map(lambda x: find_contacts(x["company"], x["known"] + x.get("found", [])), leads)
        return {lead["company"]["id"]: contacts for lead, contacts in zip(leads, results) if contacts}
