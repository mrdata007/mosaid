"""Replay the byte-exact research archive without writing to tenant or shared history."""
import argparse
import json
import re
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
from pathlib import Path

from documents.reader import fold, read_document
from procurement.pmmp_scraper import (ConsultationKey, LOT, _identity, _offer_columns, _source_line,
                                      parse_minutes, parse_notice, pv_link, verify_pv)


def _read(root, file, digest):
    if not re.fullmatch(r"[a-f0-9]{64}", digest) or file.parent != root / "files" or file.stem != digest:
        raise ValueError("Invalid archive path or digest")
    data = file.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError("Archive SHA-256 mismatch")
    return data


def lot_numbers(doc):
    numbers = set()
    for page in doc.pages:
        for row in page.lines:
            line = fold(_source_line(row))
            if match := LOT.match(line):
                numbers.add(str(int(match[1])))
        for table in page.tables:
            column = None
            for cells in table:
                heading = _offer_columns(cells)
                if heading:
                    column = heading[0].get("lot")
                elif column is not None and column < len(cells):
                    if number := re.fullmatch(r"(?:lot\s*(?:n[°ºo]?\s*)?)?(\d+)", fold(cells[column])):
                        numbers.add(str(int(number[1])))
    return sorted(numbers or {"1"}, key=int)


def score_document(notice, doc):
    results = []
    for lot in lot_numbers(doc):
        result = {"lot": lot, "outcome": "REVIEW", "offers": 0, "article44": None}
        try:
            minutes = parse_minutes(doc, lot)
            result["offers"] = len(minutes.offers)
            matched_name = minutes.winner and any(_identity(o.bidder) == _identity(minutes.winner) for o in minutes.offers)
            if minutes.unsuccessful and not minutes.winner:
                result["outcome"] = "UNSUCCESSFUL"
            elif minutes.winner and not minutes.unsuccessful and (minutes.awarded_amount or matched_name):
                result["outcome"] = "AWARD"
            elif minutes.offers:
                result["outcome"] = "OFFERS_ONLY"
            elif minutes.winner:
                result["reason"] = "Winner text without a corroborating amount or bidder row"
            source = parse_notice(notice, lot)
            estimate_source = source if source.estimate else parse_notice(doc, lot)
            category = source.category or estimate_source.category
            if (result["outcome"] == "AWARD" and estimate_source.estimate and category and estimate_source.basis
                    and minutes.basis == estimate_source.basis):
                result["article44"] = verify_pv(minutes, estimate_source.estimate, category).status
        except ValueError as exc:
            result["reason"] = str(exc).splitlines()[0][:200]
        results.append(result)
    return results


def replay_one(task):
    root, entry = task
    key = ConsultationKey.from_url(entry["consultationUrl"])
    if (key.org_acronyme, key.ref_consultation) != (entry["org"], entry["ref"]):
        raise ValueError("Manifest consultation identity mismatch")
    notice_sha = entry["detailSha256"]
    notice = read_document(_read(root, root / "files" / (notice_sha + ".html"), notice_sha))
    url = pv_link(notice, key.canonical_url)
    if len(entry["files"]) != 1:
        raise ValueError("Expected one award attachment per archived detail")
    exhibit = entry["files"][0]
    if url != exhibit["url"]:
        raise ValueError("Discovered attachment disagrees with the manifest")
    data = _read(root, root / exhibit["file"], exhibit["sha256"])
    if len(data) != exhibit["bytes"]:
        raise ValueError("Manifest byte count mismatch")
    row = {"org": entry["org"], "ref": entry["ref"], "sha256": exhibit["sha256"], "kind": exhibit["kind"],
           "pages": 0, "lots": [], "outcome": "REVIEW"}
    try:
        doc = read_document(data)
        row["pages"] = len(doc.pages)
        row["lots"] = score_document(notice, doc)
        statuses = {lot["outcome"] for lot in row["lots"]}
        if statuses <= {"AWARD", "UNSUCCESSFUL"}:
            row["outcome"] = "DECISION"
        elif statuses - {"REVIEW"}:
            row["outcome"] = "PARTIAL"
    except ValueError as exc:
        row["reason"] = str(exc).splitlines()[0][:200]
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--workers", type=int, choices=range(1, 9), default=2)
    args = parser.parse_args()
    entries = [json.loads(line) for line in args.manifest.read_text().splitlines() if line.strip()]
    if len({(e["org"], e["ref"]) for e in entries}) != len(entries):
        raise ValueError("Duplicate consultations")
    with ProcessPoolExecutor(args.workers) as pool:
        rows = list(pool.map(replay_one, ((args.manifest.parent, entry) for entry in entries)))
    lots = [lot for row in rows for lot in row["lots"]]
    summary = {"files": len(rows), "readable": sum(bool(row["pages"]) for row in rows),
               "formats": dict(Counter(row["kind"] for row in rows)), "documents": dict(Counter(row["outcome"] for row in rows)),
               "lots": dict(Counter(lot["outcome"] for lot in lots)), "article44": dict(Counter(lot["article44"] for lot in lots if lot["article44"]))}
    args.output.write_text(json.dumps({"summary": summary, "consultations": rows}, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps(summary, sort_keys=True))
    if summary["readable"] != summary["files"]:
        raise SystemExit("One or more exhibits could not be decoded")


if __name__ == "__main__":
    main()
