"""Cleans names, cities, phones and web addresses, so the same company is recognised everywhere."""
import re
import unicodedata
from urllib.parse import urlsplit

LEGAL_WORDS = {"sarl", "sarlau", "sa", "sas", "sasu", "snc", "scs", "sca", "gie", "au", "ste", "sté", "societe",
               "entreprise", "ets", "etablissements", "etablissement", "cie", "limited", "ltd", "شركة"}

CITIES = {
    "casablanca": "Casablanca", "casa": "Casablanca", "dar el beida": "Casablanca", "الدار البيضاء": "Casablanca",
    "rabat": "Rabat", "الرباط": "Rabat",
    "tanger": "Tanger", "tangier": "Tanger", "tangiers": "Tanger", "طنجة": "Tanger",
    "marrakech": "Marrakech", "marrakesh": "Marrakech", "مراكش": "Marrakech",
    "agadir": "Agadir", "أكادير": "Agadir",
    "fes": "Fès", "fez": "Fès", "فاس": "Fès",
    "kenitra": "Kénitra", "القنيطرة": "Kénitra",
    "meknes": "Meknès", "مكناس": "Meknès",
}

# Many companies share these addresses, so they do not identify one company.
SHARED_DOMAINS = {
    "facebook.com", "fb.com", "fb.me", "instagram.com", "linkedin.com", "twitter.com", "x.com", "youtube.com",
    "youtu.be", "tiktok.com", "wa.me", "whatsapp.com", "google.com", "goo.gl", "g.page", "maps.app.goo.gl", "bit.ly",
    "linktr.ee", "business.site", "wixsite.com", "wordpress.com", "blogspot.com", "sites.google.com", "avito.ma",
    "telecontact.ma", "kerix.net", "charika.ma", "pagesjaunes.ma", "marocannuaire.org", "apple.com",
}
FREE_MAIL = {"gmail.com", "yahoo.fr", "yahoo.com", "hotmail.com", "hotmail.fr", "outlook.com", "outlook.fr", "live.fr",
             "live.com", "menara.ma", "icloud.com", "ymail.com", "msn.com", "protonmail.com", "gmx.com", "iam.net.ma"}

COMPANY_LOCAL_PARTS = {
    "contact", "contacts", "info", "infos", "information", "commercial", "commerciale", "sales", "vente", "ventes",
    "direction", "administration", "admin", "accueil", "secretariat", "bureau", "office", "hello", "bonjour",
    "service", "serviceclient", "service-client", "client", "clients", "support", "compta", "comptabilite",
    "facturation", "finance", "rh", "recrutement", "achats", "achat", "devis", "marketing", "mail", "email",
}

_PHONE = re.compile(r"(?<!\d)(?:(?:\+|00)?212[\s.\-]*(?:\(0\))?[\s.\-]*0?|0)[\s.\-]*([5-8](?:[\s.\-]*\d){8})(?!\d)")
_EMAIL = re.compile(r"^[a-z0-9._%+\-]+@[a-z0-9\-]+(?:\.[a-z0-9\-]+)*\.[a-z]{2,}$")


def strip_accents(text: str) -> str:
    # Recomposed at the end, otherwise Arabic letters such as "أ" would stay split in two.
    return unicodedata.normalize("NFC", re.sub(r"[\u0300-\u036f]", "", unicodedata.normalize("NFD", text)))


def _words(text: str) -> list[str]:
    return re.findall(r"\w+", strip_accents(text.lower().replace(".", "")))


def name_key(name: str) -> str:
    words = _words(name)
    kept = [w for w in words if w not in LEGAL_WORDS]
    return " ".join(kept or words)


def clean_city(city: str | None) -> tuple[str | None, str]:
    """Returns (name to show, key used to compare)."""
    if not city or not city.strip():
        return None, ""
    key = " ".join(_words(city))
    for alias, official in CITIES.items():
        if key == " ".join(_words(alias)):
            return official, " ".join(_words(official))
    return city.strip(), key


def moroccan_phones(text: str | None) -> list[str]:
    """All Moroccan numbers found in a text, as +212XXXXXXXXX, mobiles first."""
    if not text:
        return []
    found = ["+212" + re.sub(r"\D", "", m) for m in _PHONE.findall(str(text))]
    digits = re.sub(r"\D", "", str(text))
    if not found and re.fullmatch(r"[5-8]\d{8}", digits):  # Excel often removes the first zero
        found = ["+212" + digits]
    return sorted(dict.fromkeys(found), key=lambda p: not is_mobile(p))


def is_mobile(phone: str | None) -> bool:
    return bool(phone and re.fullmatch(r"\+212[67]\d{8}", phone))


def clean_website(url: str | None) -> tuple[str | None, str | None]:
    """Returns (website, domain). Social pages and directories are not a company website: (None, None)."""
    if not url or not url.strip():
        return None, None
    url = url.strip()
    if "://" not in url:
        url = "https://" + url
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").lower().removeprefix("www.").rstrip(".")
        port = f":{parts.port}" if parts.port else ""
    except ValueError:
        return None, None
    if parts.scheme not in ("http", "https") or not re.fullmatch(r"[a-z0-9\-]+(\.[a-z0-9\-]+)*\.[a-z]{2,}", host):
        return None, None
    if any(host == s or host.endswith("." + s) for s in SHARED_DOMAINS):
        return None, None
    return f"{parts.scheme}://{parts.hostname.lower()}{port}{parts.path or '/'}", host


def clean_email(email: str | None) -> str | None:
    email = (email or "").strip().strip("<>.,;").lower()
    return email if _EMAIL.fullmatch(email) else None


def is_company_address(email: str) -> bool:
    """True for shared mailboxes (contact@, info@). A named person or a personal Gmail returns False."""
    local, _, domain = email.partition("@")
    return domain not in FREE_MAIL and local in COMPANY_LOCAL_PARTS


def clean_ice(value: str | None) -> str | None:
    digits = re.sub(r"\D", "", str(value or ""))
    return digits if len(digits) == 15 else None


def role_from_title(title: str | None) -> str:
    text = " ".join(_words(title or ""))
    if re.search(r"\b(daf|cfo|raf)\b|financ", text):
        return "daf"
    if re.search(r"comptab|accountant|accounting", text):
        return "comptable"
    if re.search(r"gerant|\b(ceo|pdg|dg|owner|founder|president|proprietaire|patron)\b|general manager|"
                 r"directeur general|directrice generale|fondat|managing director|associe", text):
        return "gerant"
    return "unknown"
