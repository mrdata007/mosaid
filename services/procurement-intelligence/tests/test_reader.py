from contextlib import nullcontext
from types import SimpleNamespace

import pytest

from documents.cps_parser import extract_bpde
from documents.reader import Document, Page, read_document


def test_legacy_archived_html_charset_and_noncontent_nodes():
    data = (
        "<html><head><meta charset='iso-8859-1'><style>x</style></head><body>"
        "<!-- header --><script>fake offer 10</script><p>Marché écarté</p></body></html>"
    ).encode("latin1")
    assert read_document(data).lines == ["Marché écarté"]
    with pytest.raises(ValueError, match="Unreadable HTML"):
        read_document("<!-- comment-only download -->")


@pytest.mark.parametrize(
    ("length", "images", "error"),
    [(251, False, "250 pages"), (1, True, "OCR"), (1, False, "no extractable text")],
)
def test_unreadable_pages_do_not_become_empty_cost_estimates(monkeypatch, length, images, error):
    page = SimpleNamespace(
        extract_text=lambda **kw: "", extract_tables=lambda: [], images=[{}] if images else []
    )
    monkeypatch.setattr(
        "documents.reader.pdfplumber.open", lambda stream: nullcontext(SimpleNamespace(pages=[page] * length))
    )

    def missing_language(page):
        raise ValueError("French/Arabic OCR unavailable")

    monkeypatch.setattr("documents.reader.ocr_lines", missing_language)
    with pytest.raises(ValueError, match=error):
        read_document(b"%PDF-1.7")


def test_blank_appendix_and_decorative_text_do_not_create_bpde_items():
    rows = (("N°", "Désignation", "Unité", "Quantité"), ("A", "Raccord", "U", "3"), ("Cachet et signature",))
    parsed = extract_bpde(Document((Page((), ((), rows)),), "x"))
    assert len(parsed) == 1 and parsed[0].code == "A"
