"""Verify the three signed PMMP award controls against a fresh or saved capture."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from typing import NamedTuple


HERE = Path(__file__).resolve().parent
SEED = HERE.parent / "pmmp-pv-seed-2026-11-22"
PORTAL = "https://www.marchespublics.gov.ma/index.php?page=entreprise."


class Award(NamedTuple):
    avis: str
    category: str
    winner: str
    amount: str
    offers: int
    article44: str | None = None
    calculated_price: str | None = None
    published_price: str | None = None


AWARDS = {
    ("o8p", "991985"): Award("509885", "TRAVAUX", "Sté LINK BETON", "3819171.00", 2, "MATCH", "3857573.25"),
    ("o8p", "1064010"): Award("542745", "FOURNITURES", "La société SARGUITRA", "69424.32", 8),
    ("p8x", "991996"): Award(
        "509891", "SERVICES", "STE TRAVAUX LUX MAROC SARL", "219024.00", 9, published_price="227640.00"
    ),
}


def controls(directory):
    records = {}
    for line in (directory / "manifest.jsonl").read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        key = (row["org"], row["ref"])
        if key in AWARDS:
            if key in records:
                raise ValueError(f"Duplicate consultation {key} in {directory}")
            records[key] = row
    if missing := AWARDS.keys() - records.keys():
        raise ValueError(f"Missing consultations {sorted(missing)} in {directory}")
    return records


def verified_bytes(directory, digest, extension):
    if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError(f"Invalid SHA-256 in {directory}")
    path = directory / "files" / f"{digest}.{extension}"
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"SHA-256 mismatch in {path}")
    return data


def verify_receipt(directory, entry, award):
    org, ref = entry["org"], entry["ref"]
    query = f"&refConsultation={ref}&orgAcronyme={org}"
    if entry["consultationUrl"] != PORTAL + "EntrepriseDetailsConsultation" + query or entry["detailStatus"] != 200:
        raise ValueError(f"Unexpected consultation URL or HTTP status for {org}/{ref}")
    if len(entry["files"]) != 1:
        raise ValueError(f"Expected one PV for {org}/{ref}")
    exhibit = entry["files"][0]
    url = PORTAL + "EntrepriseDownloadAvisJAL" + query + "&idAvis=" + award.avis
    if exhibit["url"] != url or exhibit["idAvis"] != award.avis or exhibit["status"] != 200:
        raise ValueError(f"Unexpected PV URL, idAvis or HTTP status for {org}/{ref}")
    sha = exhibit["sha256"]
    if exhibit["kind"] != "pdf" or exhibit["file"] != f"files/{sha}.pdf":
        raise ValueError(f"Unexpected PV filename for {org}/{ref}")
    page = verified_bytes(directory, entry["detailSha256"], "html")
    if not re.search(rb"""charset\s*=\s*["']?utf-8\b""", page[:16384], re.I):
        raise ValueError(f"Missing UTF-8 declaration in {org}/{ref}")
    pdf = verified_bytes(directory, sha, "pdf")
    if not pdf.startswith(b"%PDF-") or len(pdf) != exhibit["bytes"]:
        raise ValueError(f"Unexpected PV format or length for {org}/{ref}")
    return sha


def checked_award(report, expected):
    from documents.reader import clean, fold

    if len(report["lots"]) != 1:
        raise ValueError("Expected exactly one awarded lot")
    lot = report["lots"][0]
    if clean(fold(lot.get("publishedWinner") or "")) != clean(fold(expected.winner)):
        raise ValueError(f"Unexpected winning bidder {lot.get('publishedWinner')!r}")
    fields = {
        "lot": "1",
        "outcome": "AWARD",
        "category": expected.category,
        "offersBasis": "TTC",
        "awardMad": expected.amount,
        "offers": expected.offers,
        "article44": expected.article44,
        "referencePriceMad": expected.calculated_price,
        "publishedReferenceMad": expected.published_price,
    }
    for field, value in fields.items():
        if lot.get(field) != value:
            raise ValueError(f"{field} expected {value!r}, found {lot.get(field)!r}")
    return lot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="Directory for the result and any fresh capture")
    parser.add_argument("--archive", type=Path, help="Replay an existing capture without contacting the portal")
    parser.add_argument("--hash-only", action="store_true", help="Check the files and receipts using only Python")
    args = parser.parse_args()
    replay_one = None
    if not args.hash_only:
        try:
            from procurement.replay import replay_one
        except ImportError as exc:
            parser.exit(2, f"Install the PR #7 procurement service or use --hash-only. {exc}\n")

    seed_rows = controls(SEED)
    args.output.mkdir(parents=True, exist_ok=True)
    directory = args.archive
    if directory is None:
        directory = args.output / "capture"
        if directory.exists():
            parser.error(f"{directory} already exists. Use --archive to replay it or choose a new --output.")
        directory.mkdir()
        shutil.copyfile(HERE / "keys.txt", directory / "keys.txt")
        subprocess.run(
            [sys.executable, "-I", str(SEED / "fetch.py"), str(directory), str(len(AWARDS))],
            env={**os.environ, "PV_GAP": "2"},
            check=True,
        )
    capture_rows = controls(directory)
    results = []
    for key, award in AWARDS.items():
        entry = capture_rows[key]
        row = {"org": key[0], "ref": key[1], "idAvis": award.avis, "matchesArchive": False}
        try:
            expected_sha = verify_receipt(SEED, seed_rows[key], award)
            captured_sha = verify_receipt(directory, entry, award)
            if captured_sha != expected_sha:
                raise ValueError(f"PV SHA-256 changed from {expected_sha} to {captured_sha}")
            row.update(sha256=captured_sha, detailSha256=entry["detailSha256"], fetchedAt=entry["fetchedAt"])
            if replay_one is not None:
                row["lot"] = checked_award(replay_one((directory, entry)), award)
            row["matchesArchive"] = True
        except (ValueError, KeyError, OSError) as exc:
            row["error"] = str(exc)
        results.append(row)
        print(f"{key[0]}/{key[1]} (PV {award.avis}): {row.get('error', row.get('sha256'))}")

    mode = "receipts and SHA-256" if args.hash_only else "receipts, SHA-256 and parsed awards"
    result = {"checks": mode, "verifiedAt": datetime.now(timezone.utc).isoformat(), "consultations": results}
    (args.output / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    matches = sum(r["matchesArchive"] for r in results)
    print(f"{matches}/{len(AWARDS)} match the archive ({mode})")
    return 0 if matches == len(AWARDS) else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
