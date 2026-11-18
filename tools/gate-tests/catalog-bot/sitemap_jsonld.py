"""Collect product facts + photos from any shop whose product pages carry schema.org Product
data (JSON-LD) and whose sitemap lists the product pages. Rule: DECISIONS.md 2026-11-18.

Polite: names itself, one page every few seconds, skips paths the site's robots.txt disallows,
never /api/ or account pages, stops at the first block (403 / 429) or after 5 errors in a row.
Resumable: pages already seen are skipped. Photos are for internal use only.

Usage:
  python -I sitemap_jsonld.py <out_dir> <sitemap_url> [--include REGEX] [--limit N]
Output: <out_dir>/urls.txt, seen.txt, products.jsonl, products.csv, images/<sku-or-n>_<i>.<ext>
"""
import urllib.parse, csv, hashlib, html as htmllib, json, re, sys, time, urllib.request, urllib.error, urllib.robotparser
from pathlib import Path
from urllib.parse import urlparse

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
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:4] in (b"GIF8",):
        return ".gif"
    return ".bin"


def sitemap_urls(url: str, depth: int = 0) -> list[str]:
    xml = get(url)
    locs = [htmllib.unescape(l.strip()) for l in re.findall(r"<loc>\s*([^<]+?)\s*</loc>", xml)]
    if "<sitemapindex" in xml and depth < 2:
        out: list[str] = []
        for sub in locs:
            time.sleep(PAGE_DELAY)
            out += sitemap_urls(sub, depth + 1)
        return out
    return locs


def as_list(x):
    return x if isinstance(x, list) else ([] if x is None else [x])


def find_nodes(data, kind: str):
    if isinstance(data, list):
        for d in data:
            yield from find_nodes(d, kind)
    elif isinstance(data, dict):
        if kind in as_list(data.get("@type")):
            yield data
        for key in ("@graph", "mainEntity"):
            if key in data:
                yield from find_nodes(data[key], kind)


def parse(html: str, url: str) -> dict | None:
    product, crumbs = None, []
    for block in re.findall(r'<script[^>]+application/ld\+json[^>]*>(.*?)</script>', html, re.S | re.I):
        try:
            data = json.loads(block, strict=False)
        except json.JSONDecodeError:
            continue
        product = product or next(find_nodes(data, "Product"), None)
        for bl in find_nodes(data, "BreadcrumbList"):
            crumbs = [(i.get("name") or (i.get("item") or {}).get("name") if isinstance(i.get("item"), dict) else i.get("name"))
                      for i in as_list(bl.get("itemListElement"))]
    if not product:
        return None
    offer = as_list(product.get("offers"))[0] if product.get("offers") else {}
    if offer.get("@type") == "AggregateOffer":
        price, high = offer.get("lowPrice"), offer.get("highPrice")
    else:
        price, high = offer.get("price"), offer.get("highPrice")
    spec = offer.get("priceSpecification") or {}
    if isinstance(spec, list):
        spec = spec[0] if spec else {}
    brand = product.get("brand") or {}
    seller = offer.get("seller") or {}
    imgs = []
    for i in as_list(product.get("image")):
        u = i.get("url") if isinstance(i, dict) else i
        if u:
            imgs.append(u)
    for u in re.findall(r'property="og:image" content="([^"]+)"', html):  # extra gallery photos
        u = htmllib.unescape(u)
        if u not in imgs:
            imgs.append(u)
    if not crumbs:  # HTML breadcrumbs fallback (Magento)
        m = re.search(r'class="breadcrumbs"(.*?)</(?:div|nav)>', html, re.S)
        if m:
            crumbs = [htmllib.unescape(t.strip()) for t in re.findall(r">([^<>]+)<", m.group(1)) if t.strip()]
    crumbs = [c for c in crumbs if c and c.lower() not in ("accueil", "home")]
    if crumbs and crumbs[-1] == product.get("name"):
        crumbs = crumbs[:-1]
    return {
        "url": url,
        "name": product.get("name"),
        "sku": product.get("sku") or product.get("mpn") or product.get("gtin13"),
        "brand": brand.get("name") if isinstance(brand, dict) else brand,
        "seller": seller.get("name") if isinstance(seller, dict) else seller,
        "category": " > ".join(crumbs) or product.get("category"),
        "description": (product.get("description") or "").strip(),
        "price_mad": price,
        "high_price_mad": high,
        "currency": offer.get("priceCurrency"),
        "unit": spec.get("unitText"),
        "availability": (offer.get("availability") or "").rsplit("/", 1)[-1],
        "image_urls": imgs,
    }


def main() -> int:
    out, sitemap = Path(sys.argv[1]), sys.argv[2]
    include = re.compile(sys.argv[sys.argv.index("--include") + 1]) if "--include" in sys.argv else None
    limit = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else None
    (out / "images").mkdir(parents=True, exist_ok=True)
    site = urlparse(sitemap)
    robots = urllib.robotparser.RobotFileParser(f"{site.scheme}://{site.netloc}/robots.txt")
    robots.read()

    urls_file, seen_file, jsonl = out / "urls.txt", out / "seen.txt", out / "products.jsonl"
    try:
        if urls_file.exists():
            urls = urls_file.read_text(encoding="utf-8").split()
        else:
            urls = sitemap_urls(sitemap)
            urls = [u for u in dict.fromkeys(urls) if (not include or include.search(u))]
            urls_file.write_text("\n".join(urls), encoding="utf-8")
        seen = set(seen_file.read_text(encoding="utf-8").split()) if seen_file.exists() else set()
        print(f"{len(urls)} pages in sitemap, {len(seen)} already seen", flush=True)
        errors = count = 0
        for url in urls:
            if url in seen:
                continue
            if limit is not None and count >= limit:
                break
            if not robots.can_fetch(UA, url) or re.search(r"/(api|customer|account|checkout|login)/", url):
                continue
            count += 1
            time.sleep(PAGE_DELAY)
            try:
                prod = parse(get(url), url)
                errors = 0
            except Blocked:
                raise
            except urllib.error.HTTPError as e:
                print(f"{e.code} {url}", flush=True)
                prod = None
            except Exception as e:
                errors += 1
                print(f"error {url}: {e}", flush=True)
                if errors >= 5:
                    print("5 errors in a row: stopping", flush=True)
                    return 1
                continue
            if prod:
                key = re.sub(r"[^A-Za-z0-9-]", "_", str(prod["sku"] or hashlib.md5(url.encode()).hexdigest()[:10]))
                files = []
                for n, img in enumerate(prod["image_urls"][:MAX_IMAGES]):
                    time.sleep(IMG_DELAY)
                    try:
                        data = get(img, binary=True)
                    except Blocked:
                        raise
                    except Exception as e:
                        print(f"image error {img}: {e}", flush=True)
                        continue
                    dest = out / "images" / f"{key}_{n}{real_ext(data)}"
                    dest.write_bytes(data)
                    files.append(dest.name)
                prod["image_files"] = files
                with jsonl.open("a", encoding="utf-8") as f:
                    f.write(json.dumps(prod, ensure_ascii=False) + "\n")
                print(f"saved {key} {prod['name']!r} ({len(files)} photos)", flush=True)
            with seen_file.open("a", encoding="utf-8") as f:
                f.write(url + "\n")
            seen.add(url)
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
    cols = ["sku", "name", "brand", "seller", "category", "price_mad", "high_price_mad", "currency",
            "unit", "availability", "url", "image_files"]
    with (out / "products.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({**r, "image_files": " ".join(r.get("image_files", []))})


if __name__ == "__main__":
    sys.exit(main())
