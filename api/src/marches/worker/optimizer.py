"""Estimate profit on a seeded Monte Carlo grid, then solve for printable centime unit prices."""

from __future__ import annotations

from decimal import Decimal

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import lil_matrix


def line_total(milli, price):
    return (milli * price + 500) // 1000


def allocate_bordereau_lp(quantities, costs, target):
    """Integer-constrained LP with the same half-up line rounding as app._line_amounts.

    Translate variables around the pro-rata allocation before calling HiGHS. All returned
    unit prices and totals are independently verified in integer arithmetic.
    """
    base_cost = sum(line_total(q, c) for q, c in zip(quantities, costs, strict=True))
    if not costs or target < base_cost or base_cost <= 0:
        return None
    if len(costs) == 1:
        p = max(costs[0], (target * 1000 - 500 + quantities[0] - 1) // quantities[0])
        return [p] if line_total(quantities[0], p) == target else None
    n = len(costs)
    anchors = [max(c, (c * target + base_cost // 2) // base_cost) for c in costs]
    totals = [line_total(q, p) for q, p in zip(quantities, anchors, strict=True)]
    remainder = target - sum(totals)
    if remainder == 0:
        return anchors
    # Variables: price delta, line-total delta, absolute price delta. Minimize deviation
    # from proportional markup subject to the exact line rounding intervals and total.
    rows = lil_matrix((3 * n + 1, 3 * n))
    lower = np.full(3 * n + 1, -np.inf)
    upper = np.full(3 * n + 1, np.inf)
    for i, q in enumerate(quantities):
        residue = q * anchors[i] - 1000 * totals[i]
        rows[i, i], rows[i, n + i] = q, -1000
        lower[i], upper[i] = -500 - residue, 499 - residue
        rows[n + i, i], rows[n + i, 2 * n + i], upper[n + i] = 1, -1, 0
        rows[2 * n + i, i], rows[2 * n + i, 2 * n + i], upper[2 * n + i] = -1, -1, 0
    rows[-1, n : 2 * n] = 1
    lower[-1] = upper[-1] = remainder
    lb = np.r_[
        [c - p for c, p in zip(costs, anchors, strict=True)],
        [-v for v in totals],
        np.zeros(n),
    ]
    result = milp(
        np.r_[np.zeros(n * 2), np.ones(n)],
        integrality=np.r_[np.ones(n * 2), np.zeros(n)],
        bounds=Bounds(lb, np.full(3 * n, np.inf)),
        constraints=LinearConstraint(rows.tocsr(), lower, upper),
        options={"time_limit": 3.0},
    )
    if result.x is None:
        return None
    prices = [p + int(round(d)) for p, d in zip(anchors, result.x[:n], strict=True)]
    if any(p < c for p, c in zip(prices, costs, strict=True)):
        return None
    if sum(line_total(q, p) for q, p in zip(quantities, prices, strict=True)) != target:
        return None
    return prices


def optimize(
    lines, estimate, category, priors, *, seed=44, trials=2048, min_margin_bp=0
):
    costs = [int(l.get("unitCostHtCentimes") or l["cmupUnitHtCentimes"]) for l in lines]
    quantities = [int(Decimal(l["quantity"]) * 1000) for l in lines]
    # CMUP may contain fractional centimes per metre. Round the whole cost line once.
    line_costs = [
        int(l["estimatedCostCentimes"])
        if l.get("estimatedCostCentimes") is not None
        else line_total(q, c)
        for l, q, c in zip(lines, quantities, costs, strict=True)
    ]
    if any(c > 100_000_000_000_000 for c in line_costs):
        return None
    cost = sum(line_costs)
    costs = [
        max(c, (actual * 1000 - 500 + q - 1) // q)
        for q, c, actual in zip(quantities, costs, line_costs, strict=True)
    ]
    low = 80 if category == "travaux" else 75
    floor = max(
        (estimate * low + 99) // 100,
        (cost * 10000 + 9999 - min_margin_bp) // (10000 - min_margin_bp),
        sum(line_total(q, c) for q, c in zip(quantities, costs, strict=True)),
    )
    ceiling = estimate * 120 // 100
    if not cost or floor > ceiling:
        return None
    rng = np.random.default_rng(seed)
    admission = priors.get("financialAdmissionRate", 1)
    turnout = rng.poisson(priors["expectedCompetitorsLambda"] * admission, trials)
    # Simulated values are dimensionless ratios. Observed E and all proposed money stay integers.
    count = int(turnout.sum())
    if count > 4_000_000:
        raise ValueError("turnout_model_too_large")
    samples = np.clip(
        rng.normal(priors["compRatioMean"], priors["compRatioStd"], count),
        low / 100,
        1.2,
    )
    groups = np.repeat(np.arange(trials), turnout)
    sums = np.bincount(groups, weights=samples, minlength=trials)
    grid = {floor + (ceiling - floor) * i // 120 for i in range(121)}
    # Include printable offers even for a single 6-metre multiple or indivisible large quantities.
    for b in tuple(grid):
        printed = sum(
            line_total(q, max(c, (c * b + cost // 2) // cost))
            for q, c in zip(quantities, costs, strict=True)
        )
        if floor <= printed <= ceiling:
            grid.add(printed)
    ranked = []
    for b in grid:
        ratio = b / estimate
        p = (1 + (sums + ratio) / (turnout + 1)) / 2
        below = ratio <= p
        rival_below = samples <= p[groups]
        beats = np.where(
            below[groups],
            rival_below & (samples > ratio),
            rival_below | (samples < ratio),
        )
        lost = np.bincount(groups[beats], minlength=trials) > 0
        ties = np.bincount(
            groups[np.isclose(samples, ratio, rtol=0, atol=1e-13)], minlength=trials
        )
        probability = float(np.mean((~lost) / (ties + 1)))
        ranked.append((probability * (b - cost), probability, b))
    for _, probability, b in sorted(ranked, reverse=True):
        prices = allocate_bordereau_lp(quantities, costs, b)
        if prices is not None and all(
            p <= 100_000_000_000_000 and line_total(q, c) <= 100_000_000_000_000
            for p, q, c in zip(prices, quantities, costs, strict=True)
        ):
            return {
                "bidHtCentimes": str(b),
                "costHtCentimes": str(cost),
                "estimatedWinProbability": probability,
                "trials": trials,
                "seed": seed,
                "candidateCount": len(grid),
                "lines": [
                    {
                        "priceNo": l["priceNo"],
                        "itemId": l["itemId"],
                        "quantity": l["quantity"],
                        "unitPriceHtCentimes": str(p),
                        "totalHtCentimes": str(line_total(q, p)),
                    }
                    for l, p, q in zip(lines, prices, quantities, strict=True)
                ],
            }
    return None
