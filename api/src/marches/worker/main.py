"""One bounded stdin/stdout request. The worker has no database connection or portal credentials."""

import base64
import json
import os
import sys
from pathlib import Path
from uuid import UUID
from decimal import Decimal, ROUND_HALF_UP


def cost_package(package, payload):
    from .sku_matcher import (
        MatchCalibration,
        MultilingualEmbeddings,
        PgvectorEmbeddings,
        match_lines,
        unit,
    )
    from .optimizer import optimize

    spec = payload["spec"]
    costs = {(r["lotNo"], r["priceNo"]): r for r in payload.get("costs", [])}
    actual = {
        (lot["lotNo"], line["priceNo"])
        for lot in package["lots"]
        for line in lot["lines"]
    }
    if len(costs) != len(payload.get("costs", [])) or costs.keys() - actual:
        raise ValueError("unknown_or_duplicate_cost_line")
    provider, calibration = None, None
    if payload["catalog"] and actual - costs.keys():
        if model_path := os.getenv("MARCHES_EMBEDDING_MODEL"):
            from sentence_transformers import SentenceTransformer

            model = SentenceTransformer(
                model_path, local_files_only=True, trust_remote_code=False
            )
            stored = payload.get("storedVectors")
            provider = (
                PgvectorEmbeddings(model.encode, lambda _: stored)
                if stored is not None
                else MultilingualEmbeddings(model.encode)
            )
        if not payload.get("disableCalibration") and (
            directory := os.getenv("MARCHES_CALIBRATION_DIR")
        ):
            path = Path(directory) / (str(UUID(payload["companyId"])) + ".json")
            if path.is_file():
                calibration = MatchCalibration(
                    json.loads(path.read_text(encoding="utf-8"))
                )

    for lot in package["lots"]:
        no = lot["lotNo"]
        issues = lot["issues"]
        lot["bordereauLines"] = []
        lot["optimization"] = None
        lot["status"] = "review_required"
        config = payload.get("lotMarkets", {}).get(str(no), {})
        priors = config.get("priors", payload.get("priors", {}))
        estimate = config.get(
            "estimate",
            lot["estimateHtCentimes"]
            or (spec.get("estimateHtCentimes") if len(package["lots"]) == 1 else None),
        )
        lot["estimateHtCentimes"] = estimate
        issues.extend(config.get("issues", []))
        if not estimate:
            issues.append({"reason": "missing_lot_estimate"})
        lot["priors"] = priors
        if not priors.get("available"):
            issues.append({"reason": "insufficient_history"})
        unmatched = [
            line for line in lot["lines"] if (no, line["priceNo"]) not in costs
        ]
        try:
            matches = match_lines(
                unmatched,
                payload["catalog"],
                basis=payload["basis"],
                provider=provider,
                calibration=calibration,
            )
        except RuntimeError as exc:
            if str(exc) != "missing_catalog_vector" or not isinstance(
                provider, PgvectorEmbeddings
            ):
                raise
            matches = match_lines(
                unmatched,
                payload["catalog"],
                basis=payload["basis"],
                provider=MultilingualEmbeddings(model.encode),
                calibration=calibration,
            )
        matched = iter(matches)
        for i, line in enumerate(lot["lines"]):
            ref = costs.get((no, line["priceNo"]))
            if ref is None:
                line = next(matched)
                if line["matchLevel"] != "HIGH":
                    if {"reason": "sku_review_required"} not in issues:
                        issues.append({"reason": "sku_review_required"})
                else:
                    line.update(
                        costSource="cmup", unitCostHtCentimes=line["cmupUnitHtCentimes"]
                    )
            else:
                compatible = (
                    unit(line["unit"]) == unit(ref["unit"])
                    if unit(line["unit"])
                    else line["unit"].strip().casefold()
                    == ref["unit"].strip().casefold()
                )
                if not compatible:
                    issues.append(
                        {"reason": "quote_unit_mismatch", "priceNo": line["priceNo"]}
                    )
                per_unit = int(ref["unitCostHtCentimes"])
                line = {
                    **line,
                    "costSource": ref["source"],
                    "quoteSha256": ref.get("sha256"),
                    "matchLevel": "REVIEW_REQUIRED",
                    "matchConfidence": None,
                    "itemId": None,
                    "cmupUnitHtCentimes": None,
                    "unitCostHtCentimes": str(per_unit),
                    "estimatedCostCentimes": str(
                        (per_unit * Decimal(line["quantity"])).quantize(
                            Decimal(1), rounding=ROUND_HALF_UP
                        )
                    ),
                }
            lot["lines"][i] = line
        if issues or package["documentIssues"]:
            continue
        result = optimize(
            lot["lines"],
            int(estimate),
            spec["category"],
            priors,
            min_margin_bp=spec.get("minMarginBp", 0),
        )
        if result is None:
            issues.append({"reason": "no_feasible_priced_offer"})
            continue
        lot.update(optimization=result, status="ready_for_review")
        for line, priced in zip(lot["lines"], result["lines"], strict=True):
            lot["bordereauLines"].append(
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
    lots = package["lots"]
    package.update(
        priceBasis="HT",
        bordereauLines=[],
        optimization=None,
        status="ready_for_review"
        if all(l["optimization"] for l in lots)
        else "review_required",
        issues=[
            *package["documentIssues"],
            *[dict(i, lotNo=l["lotNo"]) for l in lots for i in l["issues"]],
        ],
    )
    if len(lots) == 1:
        package.update(lots[0], issues=[*package["documentIssues"], *lots[0]["issues"]])
    return package


def run(payload):
    if payload["operation"] == "cost_parsed":
        return cost_package(payload["package"], payload)
    raw = base64.b64decode(payload["file"], validate=True)
    if payload["operation"] == "page":
        from .layout import page_preview

        return page_preview(raw, payload["page"])
    if payload["operation"] == "pv":
        from .pv import parse_pv

        return parse_pv(raw, payload["meta"])
    from .cps_parser import parse_cps

    spec = payload["spec"]
    rate = (
        Decimal(spec["vatRateBp"]) / 10000
        if spec.get("vatRateBp") is not None
        else None
    )
    package = parse_cps(raw, vat_rate=rate, declared_method=spec.get("awardMethod"))
    return (
        package
        if payload["operation"] == "parse_cps"
        else cost_package(package, payload)
    )


if __name__ == "__main__":
    try:
        print(json.dumps({"data": run(json.load(sys.stdin))}, allow_nan=False))
    except (ValueError, ArithmeticError, KeyError) as exc:
        print(
            json.dumps(
                {
                    "error": str(exc)
                    if str(exc) in {"no_pv_bid_table", "unknown_or_duplicate_cost_line"}
                    else "invalid_document"
                }
            )
        )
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
