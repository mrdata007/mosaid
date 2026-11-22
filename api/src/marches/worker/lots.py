"""Split original page content on explicit BPDE lot headings without renumbering its provenance."""

import re
from dataclasses import replace

from .values import VALUE, fold, ht_centimes, tax_basis

LOT = re.compile(
    r"^(?:lot|الحصة|حصة)\s*(?:(?:n(?:[o°º]|umero)?\.?|رقم)\s*)?[:#-]?\s*(unique|\d{1,3})(?![\w.])"
)
MULTIPLE = re.compile(r"^(?:lots\b|(?:lot|الحصة)\s+\d+\s*(?:et|a|à|/|,)\s*\d+)")
ESTIMATE = re.compile(
    r"(?:estimation(?: du (?:maitre|maître) d.ouvrage)?|montant estimatif|المبلغ التقديري|التكلفة التقديرية)\b"
)


def lot_number(text):
    match = LOT.match(fold(text))
    return (1 if match[1] == "unique" else int(match[1])) if match else None


def split_lots(pages):
    # Text and table rows use the same top-left coordinate system; a heading can occur mid-page.
    groups, common, issues = {}, [], []
    current = None
    for page in pages:
        located = list(page.text_lines)
        for table in page.tables:
            for row in table:
                text = " ".join(v for v in row.cells if v)
                if (
                    row.box
                    and lot_number(text) is not None
                    and not any(
                        lot_number(t) == lot_number(text)
                        and row.box[1] <= y <= row.box[3]
                        for y, t in located
                    )
                ):
                    located.append((row.box[1], text))
        markers = sorted(
            (y, lot_number(t)) for y, t in located if lot_number(t) is not None
        )
        if any(MULTIPLE.match(fold(t)) for t in page.text.splitlines()):
            issues.append({"page": page.number, "reason": "ambiguous_lot_heading"})
        if not markers and any(
            lot_number(t) is not None for t in page.text.splitlines()
        ):
            issues.append({"page": page.number, "reason": "unlocated_lot_heading"})
        if not markers:
            (common if current is None else groups[current]).append(page)
            continue
        for (start, lot), (end, _) in zip(
            [(-float("inf"), current), *markers],
            [*markers, (float("inf"), None)],
            strict=True,
        ):
            if start == end:
                continue
            parts = [
                t
                for y, t in sorted(located, key=lambda line: line[0])
                if start <= y < end
            ]
            tables = []
            for table in page.tables:
                rows = []
                for row in table:
                    if not row.box:
                        if len(markers) > 1 or page.tables:
                            issue = {"page": page.number, "reason": "unlocated_lot_row"}
                            if issue not in issues:
                                issues.append(issue)
                        continue
                    middle = (row.box[1] + row.box[3]) / 2
                    if (
                        start <= middle < end
                        and lot_number(" ".join(row.cells)) is None
                    ):
                        rows.append(row)
                if rows:
                    tables.append(rows)
            if parts or tables:
                fragment = replace(page, text="\n".join(parts), tables=tables)
                (common if lot is None else groups.setdefault(lot, [])).append(fragment)
        current = markers[-1][1]
        groups.setdefault(current, [])
    if not groups:
        return {1: common}, [], issues
    return groups, common, issues


def lot_estimate(pages, vat_rate, issues):
    estimates = set()
    for page in pages:
        for text in page.text.splitlines():
            line = fold(text)
            label = ESTIMATE.search(line)
            if not label:
                continue
            tail = line[label.end() :]
            match = VALUE.search(tail)
            if not match:
                continue
            try:
                value = ht_centimes(match[0], tax_basis(line), vat_rate)
                if int(value) <= 0:
                    raise ValueError("invalid_estimate")
                estimates.add(value)
            except ValueError:
                issues.append(
                    {"page": page.number, "reason": "unverified_lot_estimate"}
                )
    if len(estimates) > 1:
        issues.append({"reason": "conflicting_lot_estimates"})
    return next(iter(estimates)) if len(estimates) == 1 else None
