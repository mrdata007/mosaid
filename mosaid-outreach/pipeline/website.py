"""Reads a company website: homepage + about page as plain text, and the email addresses shown on it."""
import ipaddress
import logging
import re
import socket
from dataclasses import dataclass, field
from urllib.parse import unquote, urljoin, urlsplit

import httpx
from bs4 import BeautifulSoup

from common.normalize import FREE_MAIL, clean_email, clean_website, strip_accents

log = logging.getLogger(__name__)
TEXT_LIMIT = 2000
PAGE_BYTES = 2_000_000
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; CompanyPageReader/1.0)", "Accept-Language": "fr,ar;q=0.8",
           "Accept": "text/html,application/xhtml+xml"}
ABOUT = re.compile(r"a-?propos|about|qui-?sommes|presentation|notre-?(societe|entreprise|histoire)|من-نحن")
CONTACT = re.compile(r"contact|اتصل")
EMAIL_IN_TEXT = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
NOT_EMAIL = re.compile(r"\.(png|jpe?g|gif|webp|svg|css|js)$|@(example|domain|sentry|wixpress|email|votre)"
                       r"|^(john?e?[._-]?doe|jane[._-]?doe|your[._-]?(e?mail|name)|votre[._-]?(e?mail|nom)|exemple|example)@", re.I)


@dataclass
class Site:
    text: str = ""
    emails: list[str] = field(default_factory=list)


def is_public_address(url: str) -> bool:
    """Refuses addresses that lead inside our own network (localhost, 10.x, cloud metadata...)."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return False
    try:
        found = socket.getaddrinfo(parts.hostname, parts.port or 443, proto=socket.IPPROTO_TCP)
    except (OSError, UnicodeError):
        return False
    return bool(found) and all(ipaddress.ip_address(a[4][0].split("%")[0]).is_global for a in found)


def fetch_page(client: httpx.Client, url: str) -> tuple[str, str] | None:
    """Returns (final address, html) or None. Each redirect is checked before it is followed."""
    for _ in range(5):
        if not is_public_address(url):
            return None
        try:
            with client.stream("GET", url) as response:
                if response.is_redirect:
                    url = urljoin(url, response.headers.get("location", ""))
                    continue
                if response.status_code != 200 or "html" not in response.headers.get("content-type", "html"):
                    return None
                body = b""
                for chunk in response.iter_bytes():
                    body += chunk
                    if len(body) > PAGE_BYTES:
                        break
                declared = re.search(rb"charset=[\"']?([\w-]+)", body[:3000])
                charset = response.charset_encoding or (declared.group(1).decode() if declared else "utf-8")
                try:
                    return url, body.decode(charset, errors="replace")
                except LookupError:
                    return url, body.decode("utf-8", errors="replace")
        except (httpx.HTTPError, httpx.InvalidURL, ValueError) as e:
            log.info("%s: %s", urlsplit(url).hostname, type(e).__name__)
            return None
    return None


def page_text(soup: BeautifulSoup) -> str:
    title = soup.title.get_text(" ", strip=True) if soup.title else ""
    meta = soup.find("meta", attrs={"name": "description"})
    for tag in soup(["script", "style", "noscript", "svg", "nav", "header", "footer", "form", "iframe", "title"]):
        tag.decompose()
    text = " ".join([title, (meta.get("content") or "") if meta else "", soup.get_text(" ", strip=True)])
    return " ".join(text.split())


def page_emails(soup: BeautifulSoup, html: str) -> list[str]:
    links = [unquote(a["href"][7:].split("?")[0]) for a in soup.select('a[href^="mailto:"]')]
    found = (clean_email(e) for e in links + EMAIL_IN_TEXT.findall(html))
    return list(dict.fromkeys(e for e in found if e and not NOT_EMAIL.search(e)))


def find_link(soup: BeautifulSoup, base: str, pattern: re.Pattern) -> str | None:
    host = clean_website(base)[1]
    for a in soup.find_all("a", href=True):
        target = urljoin(base, a["href"]).split("#")[0]
        words = strip_accents(unquote(urlsplit(target).path) + " " + a.get_text(" ", strip=True)).lower()
        if pattern.search(words.replace(" ", "-")) and clean_website(target)[1] == host and target != base:
            return target
    return None


def read_site(website: str | None) -> Site:
    website, domain = clean_website(website)
    if not website:
        return Site()
    with httpx.Client(headers=HEADERS, timeout=httpx.Timeout(15, connect=8), follow_redirects=False) as client:
        home = fetch_page(client, website)
        if home is None:  # some sites only answer on the other protocol
            other = website.replace("https://", "http://", 1) if website.startswith("https") \
                else website.replace("http://", "https://", 1)
            home = fetch_page(client, other)
        if home is None:
            return Site()
        base, html = home
        soup = BeautifulSoup(html, "html.parser")
        about_link = find_link(soup, base, ABOUT)
        contact_link = find_link(soup, base, CONTACT)
        emails = page_emails(soup, html)
        home_text = page_text(soup)

        about = None
        for url in [about_link] if about_link else [urljoin(base, "/a-propos"), urljoin(base, "/about")]:
            about = fetch_page(client, url)
            if about:
                break
        about_text = ""
        if about:
            soup = BeautifulSoup(about[1], "html.parser")
            emails += page_emails(soup, about[1])
            about_text = page_text(soup)
        if contact_link and not emails:
            contact = fetch_page(client, contact_link)
            if contact:
                emails += page_emails(BeautifulSoup(contact[1], "html.parser"), contact[1])

    if about_text and about_text != home_text:
        about_text = about_text[:TEXT_LIMIT // 2]
        text = f"{home_text[:TEXT_LIMIT - len(about_text) - 1]} {about_text}"
    else:
        text = home_text[:TEXT_LIMIT]

    # Keep addresses of this company: its own domain, or a free mailbox. Drops the web agency's address.
    own = [e for e in dict.fromkeys(emails)
           if e.split("@")[1] in FREE_MAIL or e.split("@")[1].removeprefix("www.") == domain]
    own.sort(key=lambda e: e.split("@")[1] != domain)
    return Site(text=text, emails=own[:3])
