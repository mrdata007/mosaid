"""Merge the collected shop catalogues into one starter catalogue for Mosaid.

Reads   <catalog_dir>/<source>/products.jsonl   (tachrone, bricoma, brikoli, ...)
Writes  <catalog_dir>/merged/catalog.csv (Excel, UTF-8), catalog.jsonl, summary.txt
Photos are NOT copied: `photos` holds paths relative to <catalog_dir> (internal use only).

Each row: one product as one shop sells it. Rows that look like the same product (same
normalised name + brand) share a `group_id`, so the import can offer them as one item.
Units are the ERP's free unit codes (lower-case, like the seed's 'piece' / 'box').
Usage: python -I merge.py <catalog_dir>
"""
import csv, json, re, sys, unicodedata
from collections import Counter
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# Mosaid top-level families, matched on the shop's category + product name (first match wins)
OUT_OF_SCOPE = r"^(animalerie|décoration|decoration|articles ménagers|accessoires téléphone|connectique|cuisine & arts de la table|jouets|beauté)"

FAMILIES = [
    ("EPI & sécurité", r"\bepi\b|sécurité|securite|casque|gant|chaussure de sécu|gilet|incendie|extincteur"),
    ("Outillage électroportatif", r"électroportatif|outil sans fil|aspirateur|cric|cultivateur|ensemble d'outils|electroportatif|perceuse|visseuse|meuleuse|perforateur|marteau piqueur|scie |sauteuse|ponceuse|défonceuse|decapeur|décapeur|rabot|poste a souder|poste à souder|soudage|compresseur|groupe électrogène|nettoyeur haute"),
    ("Outillage à main", r"outil(lage)? à main|outil a main|outillage|clé |cle |tournevis|pince|marteau|niveau|mètre|metre ruban|scie à main|cutter|truelle"),
    ("Quincaillerie & fixation", r"quincaillerie|visserie|boulon|écrou|ecrou|rondelle|cheville|vis |clou|fixation|serrure|charnière|charniere|poignée|poignee|cadenas|chaîne|chaine|corde|sangle|câble acier"),
    ("Électricité & éclairage", r"surveillance|caméra|camera|automatisme|interphone|électri|electri|câble|cable|disjoncteur|interrupteur|prise|luminaire|led|spot|éclairage|eclairage|contacteur|tableau|solaire|onduleur|gaine"),
    ("Plomberie & sanitaire", r"plomberie|sanitaire|salle de bain|robinet|mitigeur|lavabo|vasque|wc|toilette|douche|tuyau|raccord|pompe|chauffe-eau|chauffe eau|évier|evier|ppr|pvc"),
    ("Peinture & droguerie", r"peinture|droguerie|enduit|vernis|ral |rouleau|pinceau|colle|silicone|mastic|diluant|étanchéité|etancheite"),
    ("Carrelage & revêtements", r"carrelage|revêtement|revetement|parquet|faïence|faience|sol |mural|zellige|marbre|pierre|granit|travertin|onyx|plâtre|platre|staff|faux plafond"),
    ("Gros œuvre & matériaux", r"isolation|laine de verre|polystyrène|matériaux de construction|materiaux de construction|ciment|béton|beton|brique|hourdis|parpaing|agglo|sable|gravier|g1|g2|fer à béton|treillis|acier|rond à béton|chaux"),
    ("Menuiserie, bois, alu & métal", r"ferronnerie|métallurgie|metallurgie|menuiserie|bois|aluminium|porte|fenêtre|fenetre|vitr|verre|cuisine|placard|dressing|mélaminé|melamine|contreplaqué"),
    ("Chantier & engins", r"matériel de chantier|materiel de chantier|engin|grue|bétonnière|betonniere|échafaudage|echafaudage|brouette|bâtiment modulaire|batiment modulaire|base de vie|manutention|échelle|echelle|escabeau"),
    ("Chauffage & climatisation", r"climatis|chauffage|ventilat|purificateur|absorbeur|radiateur"),
    ("Jardin & piscine", r"aménagement extérieur|amenagement exterieur|jardin|piscine|arrosage|débroussailleuse|debroussailleuse|tondeuse"),
]

UNIT_WORDS = {  # shop unit text -> ERP unit code
    "pièce": "piece", "piece": "piece", "unité": "piece", "unite": "piece",
    "mètre carré": "m2", "metre carre": "m2", "m²": "m2", "m2": "m2",
    "mètre linéaire": "m", "mètre": "m", "metre": "m", "ml": "m",
    "mètre cube": "m3", "m³": "m3", "m3": "m3",
    "tonne": "t", "kilogramme": "kg", "kg": "kg", "litre": "l", "sac": "bag",
    "rouleau": "roll", "boîte": "box", "boite": "box", "carton": "box", "palette": "pallet",
    "lot": "set", "kit": "set", "paquet": "pack", "pack": "pack", "jour": "day", "heure": "hour",
}


def norm(s: str | None) -> str:
    s = unicodedata.normalize("NFKD", (s or "").lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def family(*texts: str | None) -> str:
    if re.search(OUT_OF_SCOPE, (texts[0] or "").strip().lower()):
        return "Hors métier"
    hay = " " + " ".join(t or "" for t in texts).lower() + " "
    for name, pat in FAMILIES:
        if re.search(pat, hay):
            return name
    return "Autre"


def unit_and_pack(name: str, unit_text: str | None) -> tuple[str, int | None]:
    """Base unit code + pack size when the name says one (e.g. 'BTE DE 200' -> box of 200)."""
    n = (name or "").lower()
    pack = None
    m = re.search(r"\b(?:bte|boite|boîte|sachet|lot|pack|paquet)\s*(?:de|x)?\s*(\d{1,5})\b", n) or \
        re.search(r"\b(\d{1,5})\s*(?:pcs|pièces|pieces|pc)\b", n)
    if m and int(m.group(1)) > 1:
        pack = int(m.group(1))
    if unit_text:
        u = UNIT_WORDS.get(unit_text.strip().lower())
        if u:
            return u, pack
    if re.search(r"/\s*m\b|\bau m[eè]tre\b", n):
        return "m", pack
    if re.search(r"\b(?:bte|boite|boîte)\b", n):
        return "box", pack
    if pack:
        return "pack", pack
    return "piece", pack


def display_name(name: str, src_cat: str) -> str:
    """Vague shop names ('FE510', '60x120', 'Reno') get the most specific category in front."""
    name = re.sub(r"\s+", " ", name).strip()
    words = re.findall(r"[A-Za-zÀ-ÿ]{3,}", name)
    if len(words) >= 2 or not src_cat:
        return name
    parts = [c.strip() for c in src_cat.split(">") if c.strip() and c.strip().lower() not in ("boutique", "uncategorized")]
    return f"{" ".join(parts[-2:])} › {name}" if parts else name


def rows_for(source: str, prod: dict, base: Path) -> dict:
    name = (prod.get("name") or "").strip()
    src_cat = prod.get("category") or ""
    if prod.get("subcategory"):
        src_cat = f"{src_cat} > {prod['subcategory']}"
    unit, pack = unit_and_pack(name, prod.get("unit"))
    supplier = prod.get("supplier") or prod.get("seller") or {"bricoma": "Bricoma", "brikoli": "Brikoli"}.get(source, "")
    source_id = str(prod.get("id") or prod.get("sku") or prod.get("url"))
    return {
        "catalog_id": f"{source}:{source_id}",
        "group_id": "",
        "source": source,
        "name_fr": re.sub(r"\s+", " ", name),
        "display_name": display_name(name, src_cat),
        "brand": prod.get("brand") or "",
        "supplier": supplier,
        "family": family(src_cat, name),
        "in_starter": "",
        "source_category": src_cat,
        "base_unit": unit,
        "pack_size": pack or "",
        "ref_price_mad": prod.get("price_mad") or "",
        "ref_price_unit": prod.get("unit") or "",
        "area_served": prod.get("area_served") or "",
        "photos": " ".join(f"{source}/images/{f}" for f in prod.get("image_files", [])),
        "photo_count": len(prod.get("image_files", [])),
        "source_url": prod.get("url") or "",
        "description": re.sub(r"\s+", " ", (prod.get("description") or ""))[:500],
    }


def main() -> int:
    base = Path(sys.argv[1])
    out = base / "merged"
    out.mkdir(exist_ok=True)
    rows, seen = [], set()
    for jsonl in sorted(base.glob("*/products.jsonl")):
        source = jsonl.parent.name
        if source == "merged":
            continue
        for line in jsonl.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            r = rows_for(source, json.loads(line), base)
            if not r["name_fr"] or r["catalog_id"] in seen:
                continue
            seen.add(r["catalog_id"])
            rows.append(r)
    # same product sold by several shops/suppliers: same normalised name (+ brand when known)
    keys = Counter((norm(r["name_fr"]), norm(r["brand"])) for r in rows)
    groups: dict[tuple, str] = {}
    for r in rows:
        k = (norm(r["name_fr"]), norm(r["brand"]))
        if keys[k] > 1:
            r["group_id"] = groups.setdefault(k, f"G{len(groups) + 1:05d}")
    for r in rows:
        r["in_starter"] = "no" if r["family"] == "Hors métier" else "yes"
    rows.sort(key=lambda r: (r["family"], norm(r["name_fr"])))
    cols = list(rows[0].keys()) if rows else []
    with (out / "catalog.csv").open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)
    with (out / "catalog.jsonl").open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    lines = [f"rows: {len(rows)} (in starter catalogue: {sum(1 for r in rows if r['in_starter'] == 'yes')})", f"groups of look-alike rows: {len(groups)}",
             f"rows without photo: {sum(1 for r in rows if not r['photo_count'])}",
             f"rows without price: {sum(1 for r in rows if not r['ref_price_mad'])}", "", "by source:"]
    lines += [f"  {n:5d} {s}" for s, n in Counter(r["source"] for r in rows).most_common()]
    lines += ["", "by family:"] + [f"  {n:5d} {s}" for s, n in Counter(r["family"] for r in rows).most_common()]
    lines += ["", "by unit:"] + [f"  {n:5d} {s}" for s, n in Counter(r["base_unit"] for r in rows).most_common()]
    (out / "summary.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    sys.exit(main())
