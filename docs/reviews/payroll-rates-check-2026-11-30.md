# Payroll rates: Gemini research vs Mosaid seeds (2026-11-30)

Source: Ali's Gemini research report "Dossier préparatoire de validation fiscale, sociale et paiements" (30 Nov 2026). Compared against db/migrations/0951_payroll_legal_parameters.sql (seeded UNSIGNED) and the engine 0955. Gemini is not the accountant: nothing here signs a rate. Sign-off stays with the accountant (CLI, lead runs it).

## 2026 rates: all match

| Parameter | Gemini (official source) | Mosaid seed | Match |
|---|---|---|---|
| CNSS short term + IPE, capped 6,000 DH | employee 0.33 + 0.19 = 0.52 %, employer 0.67 + 0.38 = 1.05 % (décret 2-01-2723, loi 03-14) | cnss_short_term 52 / 105 bp (IPE 19 / 38 shown apart) | ✅ |
| CNSS long term, capped | 3.96 % / 7.93 % | cnss_long_term 396 / 793 | ✅ |
| Total capped CNSS used by the engine | 4.48 % / 8.98 % | cnss_capped 448 / 898, ceiling 600,000 centimes | ✅ |
| Family allowances, no cap | employer 6.40 % | 640 | ✅ |
| TFP, no cap | employer 1.60 % | 160 | ✅ |
| AMO | 2.26 % employee, 2.26 % + 1.85 % solidarity = 4.11 % employer | 226 / 411 (solidarity 185) | ✅ |
| IR scale (annual) | 0–40k 0 %, 10 % (4,000), 20 % (10,000), 30 % (18,000), 34 % (22,000), 37 % above 180k (27,400) | identical bands and deductions | ✅ |
| Frais professionnels | 35 % ≤ 78,000; 25 % above; cap 35,000/year | identical | ✅ |
| Family reduction | 600 DH/person/year, cap 3,600, 6 people (from 1 Jan 2026) | identical | ✅ |
| SMIG | 17.92 DH/h (décret 2-25-983, BO 7469) | 1,792 centimes/h | ✅ |
| Seniority | 5/10/15/20/25 % at 2/5/12/20/25 years | identical | ✅ |
| Overtime | +25 % day (6h–21h), +50 % night, rest day +50 % / +100 % | identical | ✅ |

SMAG (97.44 DH/day from 1 Apr 2026) is not seeded: agriculture is out of payroll v1.

## Follow-ups raised by the report

1. **CNSS vs IR exempt allowances differ** (arrêté 1314-25, BO 7443, in force 1 Oct 2025): titres-repas, salissure, outillage, caisse, lait, gratifications have different ceilings for CNSS and for IR. Mosaid needs two ceilings per allowance (CNSS and IR) as legal parameters + rubric flags. → new payroll item after C6 (lead), ceilings from the accountant.
2. **Hourly workers' CNSS days**: the report says 191 h = 26 days (Code du travail art. 238), so hours ÷ 8 (24 days) under-declares. C4 already declares *distinct validated days* for hourly staff on timesheets (not hours ÷ 8); the engine fallback hours ÷ hours_per_day remains for manual input. → accountant question D1/E1 stays open; if the accountant confirms "proportional to 191 h = 26 days", change the fallback.
3. **LF 2027 is not law yet** (PLF 60-26 voted in first reading 14 Nov 2026): announced IR changes (0 % band to 60,000, frais professionnels 45 %) must NOT be loaded before publication in the BO (expected late Dec 2026). → load the 2027 payroll rows as soon as it is published; without them January 2027 runs refuse with parameter_missing, by design.
4. **Loi 54-23 (AMO) in force 1 Feb 2027**: AMO management changes, dependants up to 30, article 114 regimes end after a transition set by decree. → check the AMO rows and the "solidarity only" switch for February 2027.

## Not received
The per-question answers (A1 … E5) were not in the pasted text, only their titles. The accountant still answers the questions document; this research can be attached for them.
