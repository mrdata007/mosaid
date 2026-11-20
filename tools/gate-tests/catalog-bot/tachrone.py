"""Collect Tachrone.ma product facts + photos (Ali's decision 2026-11-18, DECISIONS.md).

Polite on purpose: names itself, one page every few seconds, never /api/ or login pages,
stops at the first block (403 / 429) or after 3 errors in a row. Resumable: products already
saved are skipped. Photos are for internal use only (tests, AI references).

Usage:  python -I tachrone.py <out_dir> [--limit N]
Output: <out_dir>/product_urls.txt, products.jsonl, products.csv, images/<id>_<n>.<ext>
"""
import urllib.parse, csv, json, re, sys, time, urllib.request, urllib.error
from pathlib import Path

BASE = "https://tachrone.ma"
UA = "MosaidCatalogBot/0.1 (slow catalogue collection)"
PAGE_DELAY = 3.0
IMG_DELAY = 1.0
MAX_IMAGES = 4

sys.stdout.reconfigure(encoding="utf-8", errors="replace")


class Blocked(Exception):
    pass


def get(url: str, binary: bool = False):
    if "/api/" in url:
        raise ValueError("refusing /api/ url")
    url = urllib.parse.quote(url, safe=":/?&=%#+,;@!$'()*~")  # non-ASCII (e.g. Arabic) links
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
            return data if binary else data.decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code in (403, 429):
                raise Blocked(f"{e.code} on {url}")
            raise
        except (TimeoutError, urllib.error.URLError, ConnectionError) as e:
            if attempt == 2:
                raise
            print(f"slow/failed ({e}), retry in {10 * (attempt + 1)}s: {url}", flush=True)
            time.sleep(10 * (attempt + 1))


def real_ext(data: bytes) -> str:
    """File extension from the bytes, not the link (links say .png for WebP files)."""
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    return ".bin"


def list_product_urls(out: Path) -> list[str]:
    f = out / "product_urls.txt"
    if f.exists():
        return f.read_text(encoding="utf-8").split()
    seen: list[str] = []
    for page in range(1, 200):
        html = get(f"{BASE}/fr/rechercher-matiere?type=produits&page={page}")
        links = sorted(set(re.findall(r'/fr/produit/[^"\\\s?#]+/\d+', html)))
        new = [l for l in links if l not in seen]
        print(f"list page {page}: {len(links)} links, {len(new)} new", flush=True)
        if not new:
            break
        seen += new
        time.sleep(PAGE_DELAY)
    f.write_text("\n".join(seen), encoding="utf-8")
    return seen


def parse_product(html: str, path: str) -> dict | None:
    for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S):
        try:
            data = json.loads(block)
        except json.JSONDecodeError:
            continue
        for node in data.get("@graph", [data]):
            if node.get("@type") == "Product":
                offer = node.get("offers") or {}
                spec = offer.get("priceSpecification") or {}
                brand = node.get("brand") or {}
                imgs = node.get("image") or []
                return {
                    "id": int(path.rsplit("/", 1)[1]),
                    "url": BASE + path,
                    "name": node.get("name"),
                    "category": node.get("category"),
                    "subcategory": node.get("additionalType"),
                    "description": node.get("description"),
                    "supplier": brand.get("name"),
                    "supplier_url": brand.get("url"),
                    "price_mad": offer.get("price"),
                    "high_price_mad": offer.get("highPrice"),
                    "unit": spec.get("unitText"),
                    "area_served": (offer.get("areaServed") or {}).get("name"),
                    "image_urls": imgs if isinstance(imgs, list) else [imgs],
                }
    return None


def main() -> int:
    out = Path(sys.argv[1])
    limit = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else None
    (out / "images").mkdir(parents=True, exist_ok=True)
    jsonl = out / "products.jsonl"
    done = set()
    if jsonl.exists():
        done = {json.loads(l)["id"] for l in jsonl.read_text(encoding="utf-8").splitlines() if l.strip()}

    try:
        urls = list_product_urls(out)
        print(f"{len(urls)} product urls, {len(done)} already saved", flush=True)
        errors = 0
        count = 0
        for path in urls:
            pid = int(path.rsplit("/", 1)[1])
            if pid in done:
                continue
            if limit is not None and count >= limit:
                break
            count += 1
            time.sleep(PAGE_DELAY)
            try:
                prod = parse_product(get(BASE + path), path)
            except Blocked:
                raise
            except Exception as e:  # network / parse problem on one page
                errors += 1
                print(f"error {path}: {e}", flush=True)
                if errors >= 3:
                    print("3 errors in a row: stopping", flush=True)
                    return 1
                continue
            errors = 0
            if not prod:
                print(f"no product data: {path}", flush=True)
                continue
            files = []
            for n, img in enumerate(prod["image_urls"][:MAX_IMAGES]):
                existing = list((out / "images").glob(f"{pid}_{n}.*"))
                if existing:
                    files.append(existing[0].name)
                    continue
                time.sleep(IMG_DELAY)
                try:
                    data = get(img, binary=True)
                except Blocked:
                    raise
                except Exception as e:
                    print(f"image error {img}: {e}", flush=True)
                    continue
                dest = out / "images" / f"{pid}_{n}{real_ext(data)}"
                dest.write_bytes(data)
                files.append(dest.name)
            prod["image_files"] = files
            with jsonl.open("a", encoding="utf-8") as f:
                f.write(json.dumps(prod, ensure_ascii=False) + "\n")
            print(f"saved {pid} {prod['name']!r} ({len(files)} photos)", flush=True)
    except Blocked as b:
        print(f"BLOCKED, stopping: {b}", flush=True)
        return 2
    finally:
        write_csv(out, jsonl)
    return 0


def write_csv(out: Path, jsonl: Path) -> None:
    if not jsonl.exists():
        return
    rows = [json.loads(l) for l in jsonl.read_text(encoding="utf-8").splitlines() if l.strip()]
    cols = ["id", "name", "category", "subcategory", "supplier", "price_mad", "high_price_mad",
            "unit", "area_served", "url", "image_files"]
    with (out / "products.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({**r, "image_files": " ".join(r.get("image_files", []))})


if __name__ == "__main__":
    sys.exit(main())
