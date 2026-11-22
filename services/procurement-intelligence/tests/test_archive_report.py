"""Reviewed controls in the byte-exact 2026-11-22 research archive."""

import json
import os
from pathlib import Path

import pytest


@pytest.mark.skipif(
    not os.environ.get("PMMP_REPLAY_REPORT"), reason="requires the separate public research archive"
)
def test_archived_award_amounts_word_decisions_and_source_digests():
    result = json.loads(Path(os.environ["PMMP_REPLAY_REPORT"]).read_text())
    assert result["summary"]["readable"] == result["summary"]["files"] == 100
    assert result["summary"]["formats"] == {"pdf": 95, "docx": 4, "doc": 1}
    docs = {row["ref"]: row for row in result["consultations"]}
    assert len({row["sha256"] for row in docs.values()}) == 100
    for ref, name, amount in (
        ("991985", "LINK BETON", "3819171.00"),
        ("991973", "SOURCE BLEUE GRANDS PROJET", "27734090.52"),
    ):
        [lot] = docs[ref]["lots"]
        assert lot["article44"] == "MATCH" and lot["awardMad"] == amount
        assert name in lot["publishedWinner"].upper()
    assert docs["1063799"]["lots"][0]["publishedWinner"].startswith("INDUS POMPES")
    assert docs["1063792"]["lots"][0]["outcome"] == "UNSUCCESSFUL"
    [services] = docs["991996"]["lots"]
    assert services["offers"] == 9 and services["publishedReferenceMad"] == "227640.00"
    assert services["awardMad"] == "219024.00" and services["article44"] is None
    [supplies] = docs["1064010"]["lots"]
    assert supplies["offers"] == 8 and supplies["awardMad"] == "69424.32"
    assert "SARGUITRA" in supplies["publishedWinner"]
    [framework] = docs["991899"]["lots"]
    assert framework["outcome"] == "REVIEW" and "Minimum/maximum" in framework["reason"]
