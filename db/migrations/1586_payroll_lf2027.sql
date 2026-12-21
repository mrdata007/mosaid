-- Loi de finances 2027 (loi n° 60-26, dahir 1-26-95, Bulletin officiel n° 7568 bis of 2026-12-11, art. 7): the payroll
-- rows from 1 January 2027. Data only; the engine (app._payroll_compute) does not change. The 2026 rows are untouched,
-- so a month of 2026 computes as before.
--
-- READ IN THE OFFICIAL ARABIC TEXT (BO pages):
--   * barème of 2027, art. 247-XXXXVII-1 (p. 9554): 0 % to 60 000; 10 % to 80 000; 20 % to 100 000; 34 % to 180 000;
--     37 % above. FOR 2027 ONLY: 2028, 2029, 2030 and 2031 (art. 73-I) each have another barème (p. 9555, 9544).
--     The law prints no deduction amounts; they are computed here from the bands, as in 0951.
--   * art. 59-I-A (p. 9544): frais professionnels 45 %, capped at 35 000 a year (the 35 % / 25 % rates are gone; the
--     two rate keys of the row are both 4500, so the threshold no longer changes anything).
--   * art. 74-I (p. 9545): 700 a year per person, at most 4 200. Art. 74-II refers to the exempt band: 60 000.
--   * art. 247-XXXXVIII (p. 9555): the 30 % withholding of art. 73-II-G is 28 % in 2027 (26 % in 2028); it still does
--     not discharge people who are not permanent staff. The renumbered art. 73-II only applies from 2031
--     (art. 7-IV-10, p. 9567), so 73-II-G-1° is still the article cited.
-- NOT CHANGED by any line of the BO we read, or outside a finance law (CNSS, AMO, TFP, SMIG, Code du travail, arrêté
-- 1314-25): copied from the row in force on 2026-12-31 and marked source_status = 'carried_over'. Each keeps the source
-- of its 2026 row, which says nothing about 2027.
-- NOT MODELLED (as before this migration): the 18 % limit on the exempt employer share of a collective complementary
-- pension (art. 57-11°), the 8 000 ceiling of the training allowance (57-16°).
--
-- Every row is UNSIGNED: a 2027 run can be computed, not checked or posted, until the accountant signs
-- (rate_unverified). legal_parameters is append-only: a wrong row here cannot be edited once applied.
INSERT INTO public.legal_parameters (code, valid_from, valid_to, value, source_url, source_date)
SELECT v.code, DATE '2027-01-01', DATE '2027-12-31', v.value::jsonb,
       'https://www.sgg.gov.ma/BO/AR/3111/2026/BO_7568-bis_Ar.pdf', DATE '2026-12-11'
  FROM (VALUES
    ('payroll.ir_brackets', '{"bands":[
      {"up_to_centimes":6000000,"rate_bp":0,"deduction_centimes":0},
      {"up_to_centimes":8000000,"rate_bp":1000,"deduction_centimes":600000},
      {"up_to_centimes":10000000,"rate_bp":2000,"deduction_centimes":1400000},
      {"up_to_centimes":18000000,"rate_bp":3400,"deduction_centimes":2800000},
      {"up_to_centimes":null,"rate_bp":3700,"deduction_centimes":3340000}],"source_status":"confirmed"}'),
    ('payroll.professional_expenses',
      '{"annual_threshold_centimes":7800000,"lower_income_bp":4500,"higher_income_bp":4500,"annual_cap_centimes":3500000,"source_status":"confirmed"}'),
    ('payroll.family_reduction',
      '{"annual_per_person_centimes":70000,"annual_cap_centimes":420000,"maximum_people":6,"child_max_age":27,"qualifying_disability_waives_age_limit":true,"child_annual_income_limit_centimes":6000000,"effective_months_after_change":1,"source_status":"confirmed"}'),
    ('payroll.occasional_withholding',
      '{"rate_bp":2800,"base":"gross_without_deduction","liberatory":false,"articles":"CGI art. 58-II-C, art. 73-II-G-1°, art. 247-XXXXVIII","source_status":"confirmed"}')
  ) AS v (code, value);

INSERT INTO public.legal_parameters (code, valid_from, valid_to, value, source_url, source_date)
SELECT p.code, DATE '2027-01-01', DATE '2027-12-31', p.value || '{"source_status":"carried_over"}', p.source_url, p.source_date
  FROM public.legal_parameters p
 WHERE p.code LIKE 'payroll.%' AND daterange(p.valid_from, p.valid_to, '[]') @> DATE '2026-12-31'
   AND p.code NOT IN ('payroll.ir_brackets', 'payroll.professional_expenses', 'payroll.family_reduction',
                      'payroll.occasional_withholding');
