"""One bounded stdin/stdout request. The worker has no database connection or portal credentials."""

import base64
import json
import os
import sys
from pathlib import Path
from uuid import UUID
from decimal import Decimal


def run(payload):
    raw = base64.b64decode(payload["file"], validate=True)
    if payload["operation"] == "pv":
        from .pv import parse_pv

        return parse_pv(raw, payload["meta"])
    from .cps_parser import parse_cps
    from .sku_matcher import MatchCalibration, MultilingualEmbeddings, PgvectorEmbeddings, match_lines
    from .optimizer import optimize

    spec = payload["spec"]
    rate = Decimal(spec["vatRateBp"]) / 10000 if spec.get("vatRateBp") is not None else None
    package = parse_cps(raw, vat_rate=rate, declared_method=spec.get("awardMethod"))
    provider, calibration = None, None
    if model_path := os.getenv("MARCHES_EMBEDDING_MODEL"):
        from sentence_transformers import SentenceTransformer

        model = SentenceTransformer(model_path, local_files_only=True, trust_remote_code=False)
        stored = payload.get("storedVectors")
        provider = (
            PgvectorEmbeddings(model.encode, lambda _: stored)
            if stored is not None
            else MultilingualEmbeddings(model.encode)
        )
    if directory := os.getenv("MARCHES_CALIBRATION_DIR"):
        path = Path(directory) / (str(UUID(payload["companyId"])) + ".json")
        if path.is_file():
            calibration = MatchCalibration(json.loads(path.read_text(encoding="utf-8")))
    lines = match_lines(
        package["lines"], payload["catalog"], basis=payload["basis"], provider=provider, calibration=calibration
    )
    priors = payload["priors"]
    package.update(
        lines=lines,
        priors=priors,
        optimization=None,
        bordereauLines=[],
        priceBasis="HT",
        status="review_required",
    )
    if not priors["available"]:
        package["issues"].append({"reason": "insufficient_history"})
    if any(l["matchLevel"] != "HIGH" for l in lines):
        package["issues"].append({"reason": "sku_review_required"})
    if not package["issues"]:
        result = optimize(
            lines,
            int(spec["estimateHtCentimes"]),
            spec["category"],
            priors,
            min_margin_bp=spec.get("minMarginBp", 0),
        )
        if result:
            package.update(optimization=result, status="ready_for_review")
            for line, priced in zip(lines, result["lines"], strict=True):
                package["bordereauLines"].append(
                    {
                        "kind": "prix",
                        "priceBasis": "HT",
                        "designation": line["designation"],
                        "unit": line["unit"],
                        "priceNo": line["priceNo"],
                        "quantity": line["quantity"],
                        "itemId": line["itemId"],
                        "vatRateBp": spec.get("vatRateBp"),
                        "unitPriceCentimes": int(priced["unitPriceHtCentimes"]),
                        "estimatedCostCentimes": int(line["estimatedCostCentimes"]),
                    }
                )
        else:
            package["issues"].append({"reason": "no_feasible_priced_offer"})
    return package


if __name__ == "__main__":
    try:
        print(json.dumps({"data": run(json.load(sys.stdin))}, allow_nan=False))
    except (ValueError, ArithmeticError, KeyError) as exc:
        print(json.dumps({"error": "no_pv_bid_table" if str(exc) == "no_pv_bid_table" else "invalid_document"}))
    except (RuntimeError, ImportError) as exc:
        print(
            json.dumps(
                {
                    "error": str(exc)
                    if str(exc) in {"layout_unavailable", "missing_catalog_vector"}
                    else "worker_unavailable"
                }
            )
        )
