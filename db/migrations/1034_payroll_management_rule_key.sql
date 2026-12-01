-- W4-2 Payroll extras, C23 (MONEY): the rule key of the gérant's pay, payroll_management, default 61715
-- "Rémunérations des administrateurs, gérants et associés" (CGNC; account numbers are data, allowed class 6171).
-- Moved out of 1010 (lead on #252): W4-4's 1031 restates the same CHECK and runs after 1010, so the key is added here,
-- after it. 1010's app._payroll_run_ledger_lines debits a gérant's gains on this key and checks that every key resolves.
-- Restated (copied from the migration APPLIED LAST that defines it):
--   ledger_account_rules_key_check   1031_payroll_occasional_ledger.sql:52  + payroll_management (keeps payroll_insurance
--                                    and occasional_pay)

-- Same guard as 0730 / 0960 / 0974 / 1031: only once 0329 is installed (0329 restates the CHECK without later keys).
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  INSERT INTO public.ledger_rule_defaults (key, code, allowed_prefixes) VALUES ('payroll_management', '61715', '{6171}')
  ON CONFLICT (key) DO NOTHING;

  -- Restated from 1031_payroll_occasional_ledger.sql:52 (applied last; keeps payroll_insurance and occasional_pay;
  -- + the key payroll_management).
  ALTER TABLE public.ledger_account_rules
    DROP CONSTRAINT ledger_account_rules_key_check,
    ADD CONSTRAINT ledger_account_rules_key_check CHECK (key IN (
      'customers', 'customer_notes', 'customer_holdbacks', 'suppliers', 'supplier_notes', 'supplier_accruals',
      'customer_advances', 'supplier_advances',
      'vat_collected', 'vat_deductible', 'vat_deductible_assets', 'vat_due', 'vat_credit', 'vat_withheld', 'vat_on_advances',
      'vat_withholding_payable', 'vat_lost_charge',
      'bank', 'cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'cheques_issued',
      'sales_goods', 'sales_finished', 'sales_no_item', 'sales_discount_goods', 'sales_discount_other',
      'purchase_discount_goods', 'purchase_discount_materials', 'purchase_goods', 'purchase_raw', 'purchase_consumable',
      'purchase_packaging', 'purchase_no_item',
      'stock_goods', 'stock_raw', 'stock_consumable', 'stock_packaging', 'stock_finished',
      'var_goods', 'var_raw', 'var_consumable', 'var_packaging', 'var_finished',
      'stock_correction_prior_years',
      'expense_default', 'contract_penalties', 'holdback_other', 'cash_shortage', 'cash_surplus',
      'opening_balance', 'result_profit', 'result_loss',
      'payroll_wages', 'payroll_bonuses', 'payroll_allowances', 'payroll_social_employer', 'payroll_family_allowances', 'payroll_tfp',
      'payroll_retirement_employer', 'payroll_net', 'payroll_cnss', 'payroll_retirement', 'payroll_ir', 'payroll_advances',
      'payroll_insurance',
      'occasional_pay',
      'payroll_management'));

  -- Existing companies (new ones are seeded from ledger_rule_defaults by the 0302 company trigger).
  INSERT INTO public.ledger_account_rules (company_id, key, account_id, from_seed)
  SELECT a.company_id, d.key, a.id, true
    FROM public.ledger_rule_defaults d
    JOIN public.ledger_accounts a ON a.code = d.code AND a.active AND NOT a.is_group
   WHERE d.key = 'payroll_management'
  ON CONFLICT DO NOTHING;
END
$key$;
