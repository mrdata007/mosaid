"""Prints every PNG of the current folder as a small JPEG in base64: the log can be read where the run's files cannot."""
import base64, glob, io
from PIL import Image

for name in sorted(glob.glob("*.png")):
    picture = Image.open(name).convert("RGB")
    picture.thumbnail((420, 940))
    out = io.BytesIO()
    picture.save(out, "JPEG", quality=60)
    print(f"PICTURE {name} {base64.b64encode(out.getvalue()).decode()}")
