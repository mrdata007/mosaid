"""Shared offline representations of HTML and text-based PDF procurement documents."""

import base64
import binascii
import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from io import BytesIO

import pdfplumber
from lxml import etree, html
from pdfminer.pdfexceptions import PDFException
from pdfplumber.utils.exceptions import PdfminerException
from pydantic import Field, model_validator

from erp_core.types import Model, money
from documents.pv_formats import legacy_word_lines, ocr_lines, raster_pdf_lines, word_xml

MAX_BYTES = 12 * 1024 * 1024
HORIZONTAL = r"[ \u00a0\u202f]"
NUMERIC = rf"(?:\d{{1,3}}(?:{HORIZONTAL}\d{{3}})+|\d{{1,3}}(?:\.\d{{3}})+|\d+)(?:[,.]\d+)?"
CURRENCY = r"(?:MAD|DHS?\.?|DIRHAMS?)"
CASH_PATTERN = re.compile(rf"(?<![\d.,])({NUMERIC})\s*{CURRENCY}\b", re.I)


def clean(value: str | None) -> str:
    return " ".join((value or "").split())


def fold(value: str) -> str:
    value = value.casefold().replace("’", "'").replace("œ", "oe")
    return "".join(ch for ch in unicodedata.normalize("NFKD", value) if not unicodedata.combining(ch))


def french_decimal(text: str) -> Decimal:
    """Read a nonnegative French quantity or amount with checked thousands groups."""
    value = clean(re.sub(rf"\s*{CURRENCY}\s*$", "", text.strip(), flags=re.I))
    if not re.fullmatch(NUMERIC, value):
        raise ValueError(f"Invalid French decimal: {text!r}")
    value = value.replace(" ", "")
    if "," in value or re.fullmatch(r"\d{1,3}(?:\.\d{3})+", value):
        value = value.replace(".", "").replace(",", ".")
    try:
        return Decimal(value)
    except InvalidOperation as exc:
        raise ValueError(f"Ambiguous decimal separators: {text!r}") from exc


def mad(text: str) -> Decimal:
    value = french_decimal(text)
    if value != money(value):
        raise ValueError(f"MAD amount has fractional centimes: {text!r}")
    return money(value)


class DocumentInput(Model):
    html: str | None = Field(None, min_length=1, max_length=MAX_BYTES)
    pdf_base64: str | None = Field(None, min_length=4, max_length=4 * ((MAX_BYTES + 2) // 3))

    file_base64: str | None = Field(None, min_length=4, max_length=4 * ((MAX_BYTES + 2) // 3))

    @model_validator(mode="after")
    def one_format(self):
        if sum(v is not None for v in (self.html, self.pdf_base64, self.file_base64)) != 1:
            raise ValueError("Supply one HTML string or one base64 document")
        return self

    def read(self):
        if self.html is not None:
            return read_document(self.html)
        try:
            data = base64.b64decode(self.pdf_base64 or self.file_base64, validate=True)
        except binascii.Error as exc:
            raise ValueError("Malformed PDF base64") from exc
        if self.pdf_base64 is not None and not data.startswith(b"%PDF-"):
            raise ValueError("Expected a PDF document")
        return read_document(data)


@dataclass(frozen=True)
class Page:
    lines: tuple[str, ...]
    tables: tuple[tuple[tuple[str, ...], ...], ...]


@dataclass(frozen=True)
class Document:
    pages: tuple[Page, ...]
    digest: str
    links: tuple[tuple[str, str], ...] = ()

    @property
    def lines(self):
        return [line for page in self.pages for line in page.lines]


def _html_page(root):
    tables = []
    row_cells = {}
    for table in root.xpath(".//table"):
        rows = []
        for row in table.xpath("./tr|./thead/tr|./tbody/tr|./tfoot/tr"):
            cells = tuple(clean(" ".join(cell.itertext())) for cell in row.xpath("./td|./th"))
            if cells:
                rows.append(cells)
                row_cells[row] = cells
        if rows:
            tables.append(tuple(rows))
    # Keep block order, including headings between different PV tables and lots.
    pieces = []
    blocks = {
        "p",
        "div",
        "li",
        "section",
        "article",
        "dt",
        "dd",
        "label",
        "tr",
        "br",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "table",
        "header",
        "footer",
        "hr",
    }

    def visit(node):
        if not isinstance(node.tag, str) or node.tag in {"script", "style", "noscript"}:
            return
        if node in row_cells:
            pieces.extend(("\n", " | ".join(row_cells[node]), "\n"))
            return
        if node.tag in blocks:
            pieces.append("\n")
        pieces.append(node.text or "")
        for child in node:
            visit(child)
            pieces.append(child.tail or "")
        if node.tag in blocks:
            pieces.append("\n")

    visit(root)
    lines = tuple(clean(line) for line in "".join(pieces).splitlines() if clean(line).strip(" |"))
    return Page(lines, tuple(tables))


def read_document(source: bytes | str) -> Document:
    data = source.encode("utf-8") if isinstance(source, str) else source
    if not data or len(data) > MAX_BYTES:
        raise ValueError("Document is empty or exceeds 12 MiB")
    digest = sha256(data).hexdigest()
    if data.startswith(b"%PDF-"):
        try:
            with pdfplumber.open(BytesIO(data)) as pdf:
                if len(pdf.pages) > 250:
                    raise ValueError("Document exceeds 250 pages")
                pages = []
                for index, page in enumerate(pdf.pages, 1):
                    lines = tuple(
                        s.strip() for s in (page.extract_text(layout=True) or "").splitlines() if s.strip()
                    )
                    if not lines and page.images:
                        lines = ocr_lines(page)
                    tables = tuple(
                        tuple(tuple(clean(c) for c in row) for row in table)
                        for table in page.extract_tables()
                    )
                    pages.append(Page(lines, tables))
        except (PDFException, PdfminerException, EOFError, TypeError, OSError) as exc:
            raise ValueError("Unreadable or encrypted PDF") from exc
        if not pages:
            pages = [Page(lines, ()) for lines in raster_pdf_lines(data, 250)]
        if not any(page.lines for page in pages):
            raise ValueError("PDF has no extractable text")
        return Document(tuple(pages), digest)
    if not data.lstrip().startswith(b"<"):
        if data.startswith(b"PK\x03\x04"):
            lines, tables = word_xml(data, MAX_BYTES)
        elif data.startswith(bytes.fromhex("d0cf11e0a1b11ae1")):
            lines, tables = legacy_word_lines(data), ()
        else:
            raise ValueError("Expected HTML, PDF, DOCX or DOC")
        if not lines:
            raise ValueError("Word document has no extractable text")
        return Document((Page(lines, tables),), digest)
    try:
        # PMMP archives may declare a legacy encoding. Prefer valid UTF-8 locally.
        try:
            data.decode("utf-8-sig")
            parser = html.HTMLParser(encoding="utf-8")
        except UnicodeDecodeError:
            parser = html.HTMLParser()
        root = html.document_fromstring(data, parser=parser)
    except (etree.ParserError, ValueError) as exc:
        raise ValueError("Unreadable HTML") from exc
    links = tuple(
        (clean(" ".join(a.itertext()) + " " + (a.get("title") or "")), a.get("href"))
        for a in root.xpath("//a[@href]")
    )
    return Document((_html_page(root),), digest, links)
