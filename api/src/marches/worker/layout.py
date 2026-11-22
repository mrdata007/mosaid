"""Page-local, top-left coordinates in PDF points for both layout engines."""

from __future__ import annotations

from dataclasses import dataclass
from io import BytesIO
import os
from typing import Protocol

import pdfplumber

Box = tuple[float, float, float, float]


@dataclass(frozen=True)
class Row:
    cells: tuple[str, ...]
    box: Box | None


@dataclass(frozen=True)
class Page:
    number: int
    text: str
    tables: list[list[Row]]
    scanned: bool = False


class LayoutBackend(Protocol):
    def extract(self, raw: bytes, pages: list[int]) -> list[Page]: ...


def union(boxes: list[Box]) -> Box | None:
    if not boxes:
        return None
    return (
        min(b[0] for b in boxes),
        min(b[1] for b in boxes),
        max(b[2] for b in boxes),
        max(b[3] for b in boxes),
    )


def vector_pages(raw: bytes) -> list[Page]:
    pages = []
    if not raw.startswith(b"%PDF-"):
        raise ValueError("expected_pdf")
    with pdfplumber.open(BytesIO(raw)) as pdf:
        if len(pdf.pages) > 500:
            raise ValueError("too_many_pages")
        for page in pdf.pages:
            tables = []
            for table in page.find_tables():
                rows = [
                    Row(tuple((v or "").strip() for v in values), row.bbox)
                    for values, row in zip(table.extract(), table.rows, strict=True)
                ]
                if rows:
                    tables.append(rows)
            text = page.extract_text() or ""
            pages.append(Page(page.page_number, text, tables, bool(page.images and len(text.strip()) < 100)))
            page.close()
    return pages


class DoclingLayout:
    def extract(self, raw: bytes, pages: list[int]) -> list[Page]:
        from pypdf import PdfReader, PdfWriter

        try:
            from docling.datamodel.base_models import DocumentStream, InputFormat
            from docling.datamodel.pipeline_options import PdfPipelineOptions, TesseractCliOcrOptions
            from docling.document_converter import DocumentConverter, PdfFormatOption
            from docling_core.types.doc import TableItem
        except ImportError as exc:
            raise RuntimeError("layout_unavailable") from exc

        # Convert the selected pages together. Docling numbers the subset from 1; map back to the original.
        reader, writer, stream = PdfReader(BytesIO(raw)), PdfWriter(), BytesIO()
        for page_no in pages:
            writer.add_page(reader.pages[page_no - 1])
        writer.write(stream)
        stream.seek(0)
        options = PdfPipelineOptions(
            do_ocr=True,
            do_table_structure=True,
            artifacts_path=os.getenv("DOCLING_ARTIFACTS_PATH"),
            ocr_options=TesseractCliOcrOptions(lang=["fra", "ara"]),
        )
        options.table_structure_options.do_cell_matching = True
        converter = DocumentConverter(
            format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options)}
        )
        doc = converter.convert(DocumentStream(name="pages.pdf", stream=stream)).document
        result = []
        for index, original in enumerate(pages, start=1):
            texts, tables = [], []
            for item, _ in doc.iterate_items(page_no=index):
                if not isinstance(item, TableItem):
                    if getattr(item, "text", ""):
                        texts.append(item.text)
                    continue
                rows = []
                for cells in item.data.grid:
                    boxes = []
                    for cell in cells:
                        if cell.bbox and len({p.page_no for p in item.prov}) == 1:
                            b = cell.bbox.to_top_left_origin(doc.pages[index].size.height)
                            boxes.append((b.l, b.t, b.r, b.b))
                    rows.append(Row(tuple(c.text for c in cells), union(boxes)))
                tables.append(rows)
            result.append(Page(original, "\n".join(texts), tables))
        return result
