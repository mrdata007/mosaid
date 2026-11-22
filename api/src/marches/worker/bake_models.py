"""Build-time downloads at immutable revisions, followed by a real offline PDF conversion."""

import os
import sys
from io import BytesIO
from pathlib import Path

# Heron checkpoint PR #2, TableFormer from the v2.3.0 release history.
MODELS = (
    (
        "docling-project/docling-layout-heron",
        "ba3d2ab1d8914adf82cbb435a2f126264673ccea",
        ["*.json", "*.safetensors", "LICENSE*"],
    ),
    (
        "docling-project/docling-models",
        "ab5918534a08ae8b739b1260b1711b3d65ef338e",
        ["model_artifacts/tableformer/**", "LICENSE*"],
    ),
)


def bake():
    from huggingface_hub import snapshot_download

    root = Path(os.environ["DOCLING_ARTIFACTS_PATH"])
    for repo, revision, files in MODELS:
        snapshot_download(
            repo_id=repo,
            revision=revision,
            allow_patterns=files,
            local_dir=root / repo.replace("/", "--"),
        )


def smoke():
    from PIL import Image, ImageDraw, ImageFont
    from .layout import DoclingLayout

    if os.getenv("HF_HUB_OFFLINE") != "1":
        raise RuntimeError("offline smoke requires HF_HUB_OFFLINE=1")
    image = Image.new("RGB", (1240, 1754), "white")
    font = ImageFont.load_default(size=44)
    draw = ImageDraw.Draw(image)
    for y, left, right in [(200, "Designation", "Quantite"), (290, "Ciment", "100")]:
        for x, word in [(100, left), (650, right)]:
            draw.rectangle((x, y, x + 550, y + 90), outline="black", width=3)
            draw.text((x + 15, y + 10), word, fill="black", font=font)
    stream = BytesIO()
    image.save(stream, format="PDF", resolution=150)
    [page] = DoclingLayout().extract(stream.getvalue(), [1])
    if not any(
        "ciment" in cell.lower()
        for table in page.tables
        for row in table
        for cell in row.cells
    ):
        raise RuntimeError(
            "offline layout/OCR/TableFormer smoke did not recover the table row"
        )


if __name__ == "__main__":
    smoke() if "--smoke" in sys.argv else bake()
