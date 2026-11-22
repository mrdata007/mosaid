"""Offline readers for scanned pages and the two Word formats served by PMMP."""

import os
import subprocess
from io import BytesIO
from zipfile import BadZipFile, ZipFile

from lxml import etree

WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _convert(args, data, name):
    try:
        result = subprocess.run(
            args, input=data, capture_output=True, timeout=90, env={**os.environ, "OMP_THREAD_LIMIT": "1"}
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError(f"{name} unavailable or timed out") from exc
    if result.returncode:
        raise ValueError(f"{name} could not read the document")
    return result.stdout.decode("utf-8", errors="replace")


def ocr_lines(page):
    # Cap raster dimensions even when a malformed PDF declares an enormous page.
    dpi = min(225, 72 * 2800 / max(page.width, page.height, 1))
    image = page.to_image(resolution=dpi).original.convert("L")
    return recognize(image)


def recognize(image):
    stream = BytesIO()
    image.save(stream, format="PNG")
    output = _convert(
        ["tesseract", "stdin", "stdout", "-l", "fra+ara", "--psm", "6", "-c", "preserve_interword_spaces=1"],
        stream.getvalue(),
        "French/Arabic OCR",
    )
    return tuple(line.strip() for line in output.splitlines() if line.strip())


def legacy_word_lines(data):
    text = _convert(["antiword", "-m", "UTF-8.txt", "-w", "0", "-"], data, "Word 97–2003 reader")
    return tuple(line.strip() for line in text.splitlines() if line.strip())


def word_xml(data, limit):
    try:
        with ZipFile(BytesIO(data)) as archive:
            info = archive.getinfo("word/document.xml")
            if info.file_size > limit or info.flag_bits & 1:
                raise ValueError("Unreadable or oversized Word document")
            with archive.open(info) as stream:
                root = etree.fromstring(
                    stream.read(limit + 1), etree.XMLParser(resolve_entities=False, no_network=True)
                )
    except (BadZipFile, KeyError, etree.XMLSyntaxError) as exc:
        raise ValueError("Invalid Word document") from exc

    def content(node):
        return " ".join("".join(p.itertext(WORD + "t")).strip() for p in node.iter(WORD + "p")).strip()

    lines, tables = [], []
    for node in root.iterfind(f"{WORD}body/*"):
        if node.tag == WORD + "p":
            line = "".join(t.text or "" for t in node.iter(WORD + "t"))
            if line.strip():
                lines.append(line.strip())
        elif node.tag == WORD + "tbl":
            rows = [
                tuple(content(cell) for cell in row.iterfind(WORD + "tc"))
                for row in node.iterfind(WORD + "tr")
            ]
            if rows:
                tables.append(tuple(rows))
                lines.extend(" | ".join(row) for row in rows)
    return tuple(lines), tuple(tables)


def raster_pdf_lines(data, max_pages):
    """PDFium can traverse indirect page trees that PDFMiner treats as empty."""
    import pypdfium2 as pdfium

    try:
        with pdfium.PdfDocument(data) as pdf:
            if not 0 < len(pdf) <= max_pages:
                raise ValueError("PDF has invalid page count")
            for index in range(len(pdf)):
                page = pdf[index]
                try:
                    scale = min(225 / 72, 2800 / max(*page.get_size(), 1))
                    bitmap = page.render(scale=scale, grayscale=True)
                    try:
                        yield recognize(bitmap.to_pil())
                    finally:
                        bitmap.close()
                finally:
                    page.close()
    except pdfium.PdfiumError as exc:
        raise ValueError("Unreadable or encrypted PDF") from exc
