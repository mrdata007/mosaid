"""Identify explicit award rules for which a price-only rank cannot predict the award."""

import re

from .values import fold


def award_method(text: str, declared: str | None = None):
    rules = {
        "technical_financial": r"marche (?:de prestations )?d[' ]etudes|note (?:globale )?technico[- ]financiere|ponderation (?:de la note )?technique",
        "lowest_markup": r"taux de majoration.{0,80}(?:le plus faible|le plus bas)",
        "lifecycle_cost": r"(?:evaluation monetaire|combinaison).{0,120}cout d[' ]utilisation",
    }
    words = fold(text)
    explicit = {method for method, pattern in rules.items() if re.search(pattern, words)}
    if declared:
        explicit.add(declared)
    return next(iter(explicit)) if len(explicit) == 1 else "mixed" if explicit else "reference_price"
