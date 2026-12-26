"""Finds companies on Google Maps through Apify and saves them.

  python -m scrapers.apify_gmaps --segment btp --city Casablanca --limit 50
  python -m scrapers.apify_gmaps --segment trading --limit 200            # all 8 cities, 200 per city
  python -m scrapers.apify_gmaps --segment btp --city Casablanca --run-id XXXX   # re-read a run already paid
"""
import argparse
import logging
import math

from common import db
from common.config import SECTORS, require, setup_logging
from common.http import ApiError, request_json
from common.normalize import clean_city

log = logging.getLogger(__name__)
API = "https://api.apify.com/v2"
ACTOR = "compass~crawler-google-places"
CITIES = ["Casablanca", "Rabat", "Tanger", "Marrakech", "Agadir", "Fès", "Kénitra", "Meknès"]
SEARCHES = {
    "btp": ["entreprise de construction", "entreprise BTP", "travaux publics", "entreprise de batiment",
            "promoteur immobilier"],
    "trading": ["grossiste", "distributeur", "import export", "materiaux de construction", "fournisseur industriel"],
    "general_sme": ["societe de services", "usine", "societe de transport", "agence de nettoyage", "imprimerie"],
    "fiduciaire": ["fiduciaire", "cabinet comptable", "expert comptable"],
}


def start_run(token: str, searches: list[str], city: str, limit: int, max_cost: float) -> str:
    # Ask for a little more than needed: the same company often appears under several searches.
    per_search = max(1, math.ceil(limit * 1.5 / len(searches)))
    run = request_json(
        "POST", f"{API}/acts/{ACTOR}/runs", safe_to_repeat=False,
        headers={"Authorization": f"Bearer {token}"}, params={"maxTotalChargeUsd": max_cost},
        json={"searchStringsArray": searches, "locationQuery": f"{city}, Maroc", "language": "fr",
              "maxCrawledPlacesPerSearch": per_search, "skipClosedPlaces": True})
    return run["data"]["id"]


def wait_for_run(token: str, run_id: str) -> str:
    """Waits until the run ends and returns the id of its results."""
    while True:
        run = request_json("GET", f"{API}/actor-runs/{run_id}", headers={"Authorization": f"Bearer {token}"},
                           params={"waitForFinish": 60}, timeout=90)["data"]
        log.info("Apify run %s: %s", run_id, run["status"])
        if run["status"] == "SUCCEEDED":
            return run["defaultDatasetId"]
        if run["status"] in ("FAILED", "ABORTED", "TIMED-OUT"):
            log.warning("The run stopped early (%s). Saving what it found.", run["status"])
            return run["defaultDatasetId"]


def read_places(token: str, dataset_id: str):
    offset, size = 0, 500
    while True:
        page = request_json("GET", f"{API}/datasets/{dataset_id}/items",
                            headers={"Authorization": f"Bearer {token}"},
                            params={"clean": "true", "format": "json", "offset": offset, "limit": size})
        yield from page
        if len(page) < size:
            return
        offset += size


def place_to_lead(place: dict, city: str, segment: str) -> db.Lead | None:
    if place.get("permanentlyClosed") or place.get("temporarilyClosed"):
        return None
    if (place.get("countryCode") or "MA").upper() != "MA" or not place.get("title"):
        return None
    return db.Lead(
        name=place["title"], source="apify_gmaps", city=place.get("city") or city, website=place.get("website"),
        phone=place.get("phoneUnformatted") or place.get("phone"),
        raw_category=place.get("categoryName") or ", ".join(place.get("categories") or []) or None,
        segment_hint=segment)


def ingest(conn, places, city: str, segment: str, limit: int) -> dict:
    counts = {"new": 0, "updated": 0, "skipped": 0}
    wanted = clean_city(city)[1]
    for place in places:
        if counts["new"] >= limit:
            break
        lead = place_to_lead(place, city, segment)
        # Google adds places from nearby towns. Keep the city that was asked for.
        if lead is None or clean_city(lead.city)[1] != wanted:
            counts["skipped"] += 1
            continue
        counts[db.upsert_company(conn, lead)[1]] += 1
        conn.commit()
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description="Find Moroccan companies on Google Maps (Apify).")
    parser.add_argument("--segment", required=True, choices=SECTORS)
    parser.add_argument("--city", action="append", help="repeat for several cities (default: all 8)")
    parser.add_argument("--limit", type=int, default=50, help="new companies to save per city")
    parser.add_argument("--search", action="append", help="your own search words instead of the built-in list")
    parser.add_argument("--max-cost-usd", type=float, default=3.0, help="spending cap per city, enforced by Apify")
    parser.add_argument("--run-id", help="read an existing Apify run again instead of paying for a new one")
    args = parser.parse_args()
    setup_logging()
    if args.limit < 1:
        parser.error("--limit must be at least 1")
    if args.run_id and len(args.city or []) != 1:
        parser.error("--run-id needs exactly one --city")
    token = require("APIFY_TOKEN")

    failed = []
    for city in args.city or CITIES:
        try:
            run_id = args.run_id or start_run(token, args.search or SEARCHES[args.segment], city, args.limit,
                                              args.max_cost_usd)
            log.info("%s: Apify run %s (reuse it with --run-id if this stops)", city, run_id)
            places = read_places(token, wait_for_run(token, run_id))
            # Connect only now: the search takes minutes, and a free cloud database drops idle connections.
            with db.connect() as conn:
                counts = ingest(conn, places, city, args.segment, args.limit)
            print(f"{city}: {counts['new']} new, {counts['updated']} already known, {counts['skipped']} skipped")
        except ApiError as e:
            failed.append(city)
            log.error("%s failed: %s", city, e)
    if failed:
        raise SystemExit(f"Not finished for: {', '.join(failed)}")


if __name__ == "__main__":
    main()
