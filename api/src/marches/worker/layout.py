"""Page-local, top-left coordinates in PDF points for both layout engines."""

from __future__ import annotations

from dataclasses import dataclass, field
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
    width: float = 0
    height: float = 0
    text_lines: list[tuple[float, str]] = field(default_factory=list)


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


def visible_page(page):
    from pypdf import Transformation
    from pypdf.generic import RectangleObject

    crop = page.cropbox
    x0, y0, x1, y1 = map(float, crop)
    angle = page.rotation % 360
    # Exact quarter turns. Trigonometric roundoff can turn a horizontal PDF rule into
    # a slightly sloping line and cause the vector table detector to drop an entire grid.
    matrices = {
        0: (1, 0, 0, 1, -x0, -y0),
        90: (0, -1, 1, 0, -y0, x1),
        180: (-1, 0, 0, -1, x1, y1),
        270: (0, 1, -1, 0, y1, -x0),
    }
    if angle not in matrices:
        raise ValueError("invalid_page_rotation")
    page.add_transformation(Transformation(matrices[angle]))
    width, height = (
        (crop.height, crop.width) if angle in (90, 270) else (crop.width, crop.height)
    )
    page.rotation = 0
    page.mediabox = page.cropbox = RectangleObject((0, 0, width, height))
    return page


def normalized_stream(raw):
    from pypdf import PdfReader, PdfWriter

    stream = BytesIO(raw)
    reader = PdfReader(stream)
    if len(reader.pages) > 500:
        raise ValueError("too_many_pages")
    if all(
        not p.rotation and p.cropbox == p.mediabox and p.mediabox.lower_left == (0, 0)
        for p in reader.pages
    ):
        stream.seek(0)
        return stream
    writer = PdfWriter()
    for page in reader.pages:
        visible_page(writer.add_page(page))
    out = BytesIO()
    writer.write(out)
    out.seek(0)
    return out


def vector_pages(raw: bytes) -> list[Page]:
    pages = []
    if not raw.startswith(b"%PDF-"):
        raise ValueError("expected_pdf")
    with pdfplumber.open(normalized_stream(raw)) as pdf:
        if len(pdf.pages) > 500:
            raise ValueError("too_many_pages")
        for page in pdf.pages:
            # pdfplumber normalizes page rotation, but its row boxes retain the CropBox offset.
            view = (
                page
                if page.cropbox == page.bbox
                else page.crop(page.cropbox, strict=False)
            )
            x0, y0, _, _ = view.bbox
            scale = float(page.page_obj.attrs.get("UserUnit", 1))
            tables = []
            for table in view.find_tables():
                rows = []
                for values, row in zip(table.extract(), table.rows, strict=True):
                    l, t, r, b = row.bbox
                    box = (
                        (l - x0) * scale,
                        (t - y0) * scale,
                        (r - x0) * scale,
                        (b - y0) * scale,
                    )
                    rows.append(Row(tuple((v or "").strip() for v in values), box))
                if rows:
                    tables.append(rows)
            lines = [
                ((line["top"] - y0) * scale, line["text"])
                for line in view.extract_text_lines(return_chars=False)
            ]
            text = "\n".join(line for _, line in lines)
            pages.append(
                Page(
                    page.page_number,
                    text,
                    tables,
                    bool(view.images and len(text.strip()) < 100),
                    view.width * scale,
                    view.height * scale,
                    lines,
                )
            )
            page.close()
    return pages


class DoclingLayout:
    def extract(self, raw: bytes, pages: list[int]) -> list[Page]:
        from pypdf import PdfReader, PdfWriter

        try:
            from docling.datamodel.base_models import DocumentStream, InputFormat
            from docling.datamodel.pipeline_options import (
                PdfPipelineOptions,
                TesseractCliOcrOptions,
            )
            from docling.document_converter import DocumentConverter, PdfFormatOption
            from docling_core.types.doc import TableItem
        except ImportError as exc:
            raise RuntimeError("layout_unavailable") from exc

        # Convert the selected pages together. Docling numbers the subset from 1; map back to the original.
        reader, writer, stream = PdfReader(BytesIO(raw)), PdfWriter(), BytesIO()
        for page_no in pages:
            visible_page(writer.add_page(reader.pages[page_no - 1]))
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
        doc = converter.convert(
            DocumentStream(name="pages.pdf", stream=stream)
        ).document
        result = []
        for index, original in enumerate(pages, start=1):
            texts, tables, positions = [], [], []
            size = doc.pages[index].size
            scale = float(reader.pages[original - 1].user_unit)
            for item, _ in doc.iterate_items(page_no=index):
                if not isinstance(item, TableItem):
                    if getattr(item, "text", ""):
                        texts.append(item.text)
                        for prov in item.prov:
                            if prov.page_no == index:
                                box = prov.bbox.to_top_left_origin(size.height)
                                positions.extend(
                                    (box.t * scale, line)
                                    for line in item.text.splitlines()
                                )
                                break
                    continue
                rows = []
                for cells in item.data.grid:
                    boxes = []
                    for cell in cells:
                        if cell.bbox and len({p.page_no for p in item.prov}) == 1:
                            b = cell.bbox.to_top_left_origin(
                                doc.pages[index].size.height
                            )
                            boxes.append(
                                (b.l * scale, b.t * scale, b.r * scale, b.b * scale)
                            )
                    rows.append(Row(tuple(c.text for c in cells), union(boxes)))
                tables.append(rows)
            result.append(
                Page(
                    original,
                    "\n".join(texts),
                    tables,
                    False,
                    size.width * scale,
                    size.height * scale,
                    positions,
                )
            )
        return result


def page_preview(raw, number):
    """PDFium's displayed CropBox includes the page rotation. Only rasterize the selected page."""
    import base64
    import pypdfium2 as pdfium

    with pdfium.PdfDocument(raw) as pdf:
        if not 1 <= number <= len(pdf) <= 500:
            raise ValueError("invalid_page")
        page = pdf[number - 1]
        try:
            width, height = page.get_size()
            bitmap = page.render(scale=min(1.75, 1400 / max(width, height)))
            try:
                stream = BytesIO()
                bitmap.to_pil().save(stream, format="PNG")
                return {
                    "page": number,
                    "png": base64.b64encode(stream.getvalue()).decode("ascii"),
                }
            finally:
                bitmap.close()
        finally:
            page.close()
