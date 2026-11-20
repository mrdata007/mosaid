"""Build <out_dir>/urls.txt for a Magento shop whose sitemap is stale (e.g. bricoma.ma):
read the category menu on the home page, page through each category (?p=N), keep product links.
Then run sitemap_jsonld.py with the same <out_dir> (it reads urls.txt when present).

Usage: python -I magento_urls.py <out_dir> <home_url>
"""
import re, sys, time
from pathlib import Path
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).parent))
from sitemap_jsonld import Blocked, get, PAGE_DELAY  # noqa: E402


def main() -> int:
    out, home = Path(sys.argv[1]), sys.argv[2].rstrip("/")
    out.mkdir(parents=True, exist_ok=True)
    host = urlparse(home).netloc
    page = get(home + "/")
    cats = sorted(set(re.findall(rf'href="(https://{re.escape(host)}/[a-z0-9-]+(?:/[a-z0-9-]+)*\.html)"', page)))
    # leaf categories have a slash (parent/child.html); keep parents too, duplicates are dropped below
    cats = [c for c in cats if "/Conseils/" not in c]
    print(f"{len(cats)} category pages", flush=True)
    products: dict[str, None] = {}
    try:
        for cat in cats:
            for p in range(1, 400):
                time.sleep(PAGE_DELAY)
                try:
                    html = get(f"{cat}?p={p}")
                except Blocked:
                    raise
                except Exception as e:
                    print(f"skip {cat} p{p}: {e}", flush=True)
                    break
                links = re.findall(r'class="product-item-link"\s+href="([^"]+)"', html)
                new = [l for l in links if l not in products]
                for l in links:
                    products[l] = None
                if not new:  # Magento repeats the last page when p is too high
                    break
            print(f"{cat}: total products so far {len(products)}", flush=True)
    except Blocked as b:
        print(f"BLOCKED, stopping: {b}", flush=True)
        return 2
    finally:
        (out / "urls.txt").write_text("\n".join(products), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
