"""Keeps only what the person wrote, and recognises a clear STOP without any AI."""
import re

from bs4 import BeautifulSoup

from common.copy_rules import OPT_OUT, plain

# Where the copy of our own email starts. Without this, our own "Répondez STOP" line would look like a STOP.
QUOTE_START = re.compile(
    r"^\s*(>|le .{0,120}a ecrit\s*:|on .{0,120}wrote:|-{2,}\s*(original|message|forwarded)|_{5,}|"
    r"(de|from|من)\s*:\s.*(@|<)|في .{0,120}كتب)", re.S)
STOP_WORDS = r"(stop|unsubscribe|desabonner|desinscrire|desinscription|desabonnement|توقف|توقفوا|قف|ستوب|إلغاء الاشتراك)"
STOP = re.compile(
    rf"^\W*(svp|merci|please|bonjour|salam)?\W*{STOP_WORDS}\W*(svp|merci|please|s'il vous plait|شكرا)?\W*$|"
    r"ne (me|nous) (contactez|ecrivez|recontactez|envoyez) plus|(retirez|supprimez|enlevez)[ -](moi|nous|mon|notre)|"
    r"\b(me|nous) desabonner|\bdesabonnez|\bdesinscrivez|ne plus (recevoir|etre contacte)|"
    r"remove me|take me off|stop (emailing|contacting|sending|messaging)|لا تراسلوني|لا تتصلوا|المرجو عدم")


def clean_reply(text: str) -> str:
    if re.search(r"<(html|body|div|p|br|blockquote|span)\b", text, re.I):
        soup = BeautifulSoup(text, "html.parser")
        for quoted in soup.select("blockquote, .gmail_quote, .gmail_quote_container, #appendonsend, "
                                  "#divRplyFwdMsg, #divRplyFwdMsg ~ *, .moz-cite-prefix, style, script, head"):
            quoted.decompose()
        for tag in soup.find_all(["br", "p", "div", "tr", "li"]):
            tag.insert_before("\n")
        text = soup.get_text()
    kept = []
    lines = text.replace("\r", "").split("\n")
    for i, line in enumerate(lines):
        # "Le lun. 5 janv. 2027 à 10:12, X <x@y.ma> a écrit :" is often cut over two lines.
        if QUOTE_START.search(plain(line)) or QUOTE_START.search(plain(" ".join(lines[i:i + 2]))) and \
                re.match(r"^\s*(le|on|في)\s", plain(line)):
            break
        kept.append(line.strip())
    text = "\n".join(kept)
    for line in OPT_OUT.values():
        text = text.replace(line, "")
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def is_stop(text: str) -> bool:
    """text must already be cleaned."""
    simple = plain(text)
    lines = [x for x in simple.split("\n") if x.strip()]
    return bool(STOP.search(" ".join(lines)) or any(STOP.search(x) for x in lines[:3]))
