// Every { code } the API can answer. The app maps each one to a picture + colour + sound
// (never to a sentence). A code the app does not know is shown as the generic red picture.

/** Codes made by the API itself. */
export const API_ONLY_CODES = [
  'AI_CREDITS_EXHAUSTED',
  'invalid_input',
  'invalid_layout',
  'words_too_long',
  'payee_too_long',
  'print_field_too_long',
  'unknown_op',
  'no_session',
  'pin_required',
  'not_found',
  'internal',
  'procurement_unavailable',
  'procurement_document_invalid',
  'procurement_invalid_response',
  'rate_limited',
  'too_large',
  // Excel / CSV import (plan 2026-11-19 D3): a file refused before any line is read (= contract
  // imports/cells.ts IMPORT_FILE_ERRORS, too_large above; a web test keeps the two lists together)
  'old_xls',
  'unsupported_type',
  'unsafe_file',
  'too_many_rows',
  'too_many_columns',
  'cell_too_long',
  'parse_timeout',
  'parser_busy',
  'empty_file',
  'bad_encoding',
  // login (Task 3)
  'invalid_code',
  'invalid_login',
  'weak_pin',
  'pin_not_allowed',
  // 0691: the same refusal of a password login for an owner of the company (no admin to ask: Mosaid support)
  'pin_not_allowed_owner',
  // 0039: the PIN was reset; this phone must choose a new one (POST /v1/auth/pin)
  'new_pin_required',
  // files (Task 5): not an allowed type, or not what it claims to be
  'invalid_file',
  // Plan 4b W4: a cookie-authenticated browser request without the X-Mosaid-Web header or from an
  // Origin not in WEB_ORIGINS (CSRF guard)
  'bad_origin',
  // 0141 Marchés AI: no model client on this server (AI not switched on here), or the model
  // could not be reached (503).
  'ai_unavailable',
  // 0060 trial: the company's trial is over (read-only: a write was refused by the database's
  // read-only transaction, SQLSTATE 25006), or the account is blocked (only plan.status /
  // me.permissions / me.company run). Both 403.
  'account_read_only',
  'account_blocked',
  // 0155: a shared-device route (face tiles / photo) from a browser that is not the company's shared device
  'no_device',
  // 0156: owner recovery is not set up on this server (no code sender configured)
  'recovery_unavailable',
  // 2026-11-20: e-mail only server (no SMS provider): owner recovery starts only from an e-mail (409)
  'recovery_email_only',
  // 0175: an op of the construction pack while the company has the pack off (403; nothing deleted)
  'pack_off',
  // 0193: password login refused on a browser that is the company's shared device (403, nothing counted)
  'shared_device',
  // 1380 activation link: dead for any reason (unknown, used, revoked, expired, five wrong numbers: one answer, 401)
  // and a phone number that is not the seat's (401, counted)
  'activation_invalid',
  'wrong_phone',
  // 0193: the first-login set-up from a browser that has no open set-up right (401)
  'setup_not_allowed',
  // 0193: a new password that breaks a rule (400; the answer adds { reason }, PASSWORD_PROBLEMS)
  'weak_password',
  // 0193: too many password hashes waiting on this server right now (503; try again)
  'busy',
  // 0194: POST /v1/web/account/password, the current password is wrong (403; counted, 5 -> locked)
  'wrong_password',
  // Voice slice 6 (POST /v1/voice/name): no ElevenLabs key on the server (503); the company's "say
  // names" switch is off (403); this month's voice budget is used up (402); ElevenLabs failed (502).
  'voice_off',
  'voice_names_off',
  'voice_budget_reached',
  'voice_provider_error', 'voice_name_busy',
  // sage-task-1
  'bank_write_online_only',
  // plans
  'plan_module_locked',
  // L4 exports (docs/specs/2026-11-25/L4-exports.md): over 50,000 rows (413); the export cannot run now (503)
  'export_too_large',
  'export_unavailable',
  // PWA (0791): typed 12-digit enrolment codes temporarily paused after 60 server-wide wrong guesses in 10 min (429)
  'short_code_paused',
  // Payroll C8 SIMT (1036): dedicated SIMT emitter code missing/invalid in payroll_settings, or ASCII name empty (409)
  'simt_emitter_code_missing',
  'simt_name_empty',
  // 1120 CNSS e-BDS: the month's BDS file cannot be written yet; payroll.cnss_month + planBds name every reason (409).
  'cnss_bds_refused',
  // Payroll C11: the DTS file of a year whose missing list is not empty (409, payroll.dts_year names each item).
  'dts_incomplete',
  // W5-5c (1221): public inbox upload link disabled, malware detected, or ClamAV unavailable (fail closed).
  'inbox_public_off',
  'infected_file',
  // the sender phone of a public upload is not a Moroccan number (400, nothing stored)
  'invalid_phone',
  'scanner_unavailable',
  // W5-3: manual collection e-mail route (no provider configured = 503; provider refused/timed out = 502)
  'mail_unavailable',
  'mail_send_failed',
  // 1635: connect Google contacts (503: not set up on this server; 502: Google refused or did not answer; 409: no right ticked)
  'google_unavailable',
  'google_failed',
  'google_rights_missing',
  // 1452: send a quote / invoice by e-mail from Ventes (409: the company has no e-mail;
  // a send of the same document is running or has just left)
  'company_email_missing',
  'send_in_progress',
  // 1494: per-company module switch disabled by staff (403; nothing deleted)
  'module_disabled',
] as const;

/** Codes raised by the database (RAISE EXCEPTION '<code>' in db/migrations), passed through. */
export const DB_CODES = [
  'vat_exemption_required',
  // 0140 / 0141 Marchés AI (409): the AI task is off for this company (switch set by us), the
  // month's AI budget would be passed by the next call, another AI task runs on this tender.
  'ai_budget_exceeded',
  // 1131 (409): the company's owner has not accepted the latest 'ai_data' text: no AI or voice call leaves.
  'ai_data_not_accepted',
  // 1130 (409): the text accepted is not the latest version of its kind, or not the exact text stored.
  'terms_outdated',
  'ai_busy',
  'ai_disabled',
  // 0054: stock.revalue when the value changed since the user saw it.
  'value_changed',
  // 1608 (409): someone saved this draft since the person opened it: nothing was written.
  'draft_changed',
  'already_decided',
  'already_verified',
  'already_reversed',
  'backdated',
  'basis_locked',
  // 0727: the cost basis cannot change once a ledger was switched on (live or paused): a staff job (409)
  'ledger_live_basis',
  'batch_required',
  'budget_frozen',
  'check_required',
  // 0741: counted first-count lines whose cost is still to check need a costs.view validator (409); an opening
  // value (qty x cost) too large to store (400).
  'first_count_costs_unchecked',
  'first_count_costs_basis_changed',
  'first_count_value_too_large',
  // 0775: starting or adding an item already in another open count sheet on the same store (409, with DETAIL)
  'stock_count_overlap',
  'code_taken',
  // 0145: "Nouveau devis" on a CRM card without a customer (409)
  'customer_required',
  'no_default_location',
  // 0068: the bid's filing deadline is past (request a check, mark filed)
  'deadline_passed',
  // 0098: the company's "Connecteurs IA autorisés" switch is off, or the assistant is not ticked (409)
  'connectors_off',
  // 0132: decomptes.save, a cumulative quantity below the previous décompte's (409)
  'cumulative_decrease',
  'delivery_required',
  // 0089: a quote / order line under the proposed price by more than the writer's discount limit (400)
  'discount_over_limit',
  'document_linked',
  'draft_only_role',
  // 0098: "Préparer des brouillons" ticked while the company's "Brouillons autorisés" switch is off (409)
  'drafts_off',
  'duplicate_document',
  // 0080: workers.save / workers.accept, a CIN already used by another employee of the company (409)
  'duplicate_id_number',
  // 0156: recovery.set_email, the address is another person's (409)
  'email_taken',
  // 0157: recovery.set_channel 'email' before the e-mail is verified (409)
  'email_unverified',
  // 0157: recovery.set_channel 'sms' for an account with no phone (409)
  'phone_missing',
  'duplicate_partner',
  // 0089: a price-list rule / customer price that already exists for the same key (409)
  'duplicate_rule',
  // 0076: units.save, a unit code already used in the company (409)
  'duplicate_unit',
  'empty_document',
  'expired_only',
  // 0075: the file is already the file of another document
  'file_in_use',
  'forbidden_role',
  'format_locked',
  'immutable_row',
  // 0230 ledger: an entry that does not balance (400), a line on a group / inactive account (400), a
  // document dated in a locked month (409) or in a closed year (409)
  'unbalanced_entry',
  'account_not_postable',
  'period_locked',
  'recovery_numbering_hold',
  'year_closed',
  // 0238: a blocking ledger check differs at a month lock / year close (409); the ledger is not switched on (409)
  'ledger_mismatch',
  'vat_review_changed',
  'ledger_not_live',
  // 0231: a ledger account with lines or sub-accounts whose code is changed (409)
  'account_in_use',
  // Task 14: the activation (or its dry run) did not finish inside the API's 15 s cut: nothing recorded; run it from the
  // server with `npm run ledger-activate` (api package), which has no time limit (409, not worth retrying here)
  'ledger_cli_required',
  // 0232: a posting rule key that has no row (400: a company setup problem, never silently another account)
  'rule_missing',
  // 0237 activation: the cost basis does not fit the VAT answer (400), the checks are not clean (409)
  'basis_conflict',
  // 0239: a manual line on a control account - stock, cash, cheques, notes in hand (400)
  'control_account',
  'cash_default_required',
  'employee_already_active',
  'insufficient_cash',
  'insufficient_stock',
  // 0167: a cheque / LCN a deposit slip cannot take (not incoming, not recorded, already on a live slip) (409)
  'instrument_unavailable',
  // 1621: a bank line undone while one of its cheques came back unpaid since (409)
  'instrument_bounced',
  'invalid_amount',
  // 1442: prices printed TTC need the VAT rate read on every row to be brought to HT (409 not needed: a plain refusal)
  'vat_missing',
  'invalid_date',
  'cheque_future_date',
  'profile_uncalibrated',
  'reprint_reason_required',
  'arabic_words_unconfirmed',
  // 0186: a customer on manual credit hold: confirming an order / posting a delivery note (409)
  'credit_hold',
  'invalid_event',
  'identity_document_type_required',
  'arf_change_reason_required',
  // 0201 automatic e-mails: a customer's e-mail or language that is not acceptable.
  'invalid_input',
  'invalid_ice',
  'invalid_movement',
  'invalid_quantity',
  'invalid_rate',
  'vat_rate_retired',
  // 0653: Taxes "Nouveau" on a rate already in the company's list (nothing renamed)
  'vat_rate_exists',
  'invalid_transition',
  'price_basis_changed',
  'last_owner',
  'mentions_unverified',
  'missing_mentions',
  'opening_not_issued',
  // 0133: decomptes.create_invoice, a negative instalment at a VAT rate (credit note path = Left) (409)
  'negative_instalment',
  'no_conversion',
  'no_estimate',
  'no_stock_item',
  'not_found',
  'not_live',
  // 0135: tenders.create_from_notice on a notice the importer could not read (409)
  'notice_unreadable',
  'not_member',
  'number_taken',
  'other_company',
  'over_allocated',
  // 1606: goods <-> service on an item that has stock, a movement or a document line (409).
  'item_type_in_use',
  // 1601 customer refunds: more than the unused credit really received, or a payment / allocation a refund rests on that is
  // cancelled or released first, or a refund still matched to a bank statement line (409); dated before the credit existed (400).
  'refund_above_credit',
  'refund_before_credit',
  'refund_linked',
  'refund_matched',
  // 1607: a payment or an expense still matched to a bank statement line is cancelled (409): undo that match first
  'bank_matched',
  'seller_cash_art_193',
  'backdated_settlement',
  'last_closed_turnover_ht_required',
  'ras_certificate_required',
  'net_settlement_mismatch',
  'over_credit',
  'over_delivered',
  'over_invoiced',
  // 1568 (deposit invoices): invoices.create_deposit would take the order's live deposits to or above its TTC (400)
  'deposit_over_order',
  // 1570: invoices.post, a deposit the draft deducts was credited or taken by another invoice since (409, re-save the draft)
  'deposit_changed',
  // 0168: a bon de retour above delivered - already returned - already credited (400)
  'over_returned',
  // 0732 (GA-03): receipts.post above what is still open on an order line without confirmOver (409)
  'over_receipt_unconfirmed',
  'owner_role_locked',
  // 0930: no op gives the owner role to anyone (409)
  'owner_role_not_assignable',
  // 1086: an owner transfer is pending (409), expired (409), or nominee has no/reset PIN (409)
  'owner_transfer_pending',
  'owner_transfer_expired',
  'nominee_no_pin',
  'nominee_pin_reset',
  // 1086 (lead 2026-12-03): the nominee has no phone and no verified e-mail to recover the account (409)
  'nominee_no_recovery',
  // 1085: a shop account can never hold the owner seat (409)
  'owner_shop_account',
  'partner_mismatch',
  'phone_taken',
  'price_required',
  'project_closed',
  'project_not_closable',
  // 0080: attendance.sheet_validate while a worker on the sheet is still proposed (409)
  'proposal_pending',
  'quota_exceeded',
  // 0168: a bon de retour on a line already invoiced: use a credit note (409)
  'return_invoiced',
  'reversal_not_possible',
  'role_in_use',
  'role_inactive',
  'role_name_taken',
  'run_closed',
  // W2-E 0680: cancel a run that still has a confirmed material line (reverse it first, 409)
  'run_has_usage',
  'run_not_closable',
  // W2-E 0682: closing into an existing lot number with another expiry date (409)
  'batch_expiry_conflict',
  // G11 0931: closing a run that puts goods into stock with nothing recorded against it (no confirmed
  // material line, no worked minutes) and no typed cost: it would enter stock at 0 DH (409)
  'run_no_cost',
  // 0103: checks.decide with expectedRev when the subject changed since the Checker's page read it (409)
  'stale',
  // 0104: site_stock.cancel_direct_receipt when the site store moved on that item after the receipt (409)
  'stock_moved_after',
  // 0068: "Marquer déposé" (or a check request) while a paper, a price or a caution is missing
  'tender_not_ready',
  // 0182: a 21st saved search (Marchés alerts are capped at 20 per person) (409)
  'too_many',
  // 0130-0133: a contract term is empty (request a terms check, create / propose a décompte, invoice) (409)
  'terms_incomplete',
  // 0663: a non-zero price revision on a décompte of a contract with no "TVA de la révision" (409)
  'revision_rate_missing',
  // 0115: an inbox item that is still being read (reclassify, draft, reject wait for the reader) (409)
  'not_ready',
  'totals_mismatch',
  'unknown_permission',
  // 0080: a worker counted more than one full day on one date across sites (409)
  'worker_busy',
  // 0195: another import of the same company and target is running a chunk right now (409)
  'import_busy',
  // 0196: a remap to a column whose cells were not kept after the first test (unmapped then) (409)
  'import_column_pruned',
  // 0225 Parler à Said (409): the company's switch is off; a conversation of the company is already
  // open; this month's (or today's) conversation minutes are used up.
  'voice_chat_off',
  'voice_chat_busy',
  'voice_minutes_reached',
  // 0850 Mosaid IA text chat: server flag or company switch is off.
  'text_chat_off',
  // 1628 Messages (409): the company switch is off; the other person of a one-to-one chat has left.
  'team_chat_off',
  'team_chat_person_gone',
  // sage-task-1
  'parameter_missing',
  'rate_unverified',
  // plans
  'login_limit_reached',
  // Ledger Step 0
  'supplier_return_link_required',
  'supplier_return_link_invalid',
  'supplier_return_posting_unavailable',
  // Ledger L2 purchases and expenses
  'supplier_discount_original_required',
  'supplier_discount_account_unavailable',
  'expense_category_account_required',
  'supplier_discount_stock_return',
  'supplier_discount_activation_blocked',
  // L2 VTE-01
  'vat_exemption_required',
  'vat_exemption_credit_source_required',
  'vat_exemption_out_of_scope',
  'vat_exemption_activation_required',
  'vat_exemption_activation_out_of_scope',
  // Finance agent V1 (0706-0710)
  'finance_agent_off',
  'self_decision',
  'reason_required',
  // Payroll C4 (0956-0958): a principal run of the month already exists (409); the check found a blocking warning (409,
  // payroll.run_get lists them); a typed line on an engine rubric code (400); the engine refused a legal parameter (409)
  // or a person's inputs (400).
  'run_exists',
  'run_blocked',
  'rubric_reserved',
  'parameter_invalid',
  'payroll_input_invalid',
  // Payroll C6 (0959-0961): posting a run with nobody paid (409); a run that takes advances back before C8 (409).
  'run_empty',
  'advances_unsupported',
  // 0973 (Fable review): reversing a month whose people have a later regularisation payslip posted (December or the
  // leaving month): that later run must be reversed first (409).
  'later_regularisation_posted',
  // Payroll C7 (0976): a mandatory payslip mention is missing at the first print (409, detail = the mention codes).
  'payslip_incomplete',
  // 1177: the opening year to date is locked once a payslip of the person's year is posted (409); exempt amounts above
  // the gross outside the taxable gross (400).
  'opening_ytd_locked',
  'opening_ytd_exempt_over',
  // W4-4 (1030): an occasional payment by cheque is refused until it goes through the cheque register (0991) (409).
  'occasional_cheque_unsupported',
  // 1120 CNSS e-BDS: a préétabli file that is not one (400, detail 'line N'), of another month or another affiliate, or the
  // company has no CNSS number (409).
  'cnss_preetabli_invalid',
  'cnss_preetabli_other_month',
  'cnss_preetabli_other_affiliate',
  'cnss_company_number_missing',
  // Payroll C11 (1110): a matricule that is not digits only (400; the DTS file types it as a number).
  'matricule_digits_only',
  // 0972: payroll comes with the Pro and Marchés plans; the owner of an Atelier company cannot switch it on (403).
  'plan_upgrade_required',
  // Payroll C8 (1000-1003, 1037): advance balance exceeded (409); cannot reverse paid run (409);
  // missing/bad RIB (409); transfer already paid or batch already exists without confirmReissue (409).
  'advance_exceeded',
  'payments_exist',
  'rib_missing',
  'rib_invalid',
  'rib_length',
  'rib_unreadable',
  'transfer_already_paid',
  'transfer_exists',
  // 1171 (P1-12): a cash / cheque wage payment for people in the run's exported, not voided transfer file (409).
  'wages_in_transfer_file',
  // 1170 (P0-2): cancelling / bouncing a handed-over cheque or LCN through the generic payment status op; its
  // outcome goes through the cheque module (409).
  'issued_paper_managed',
  // W5-5b (1222): inbox RH gatekeeper lock — reading / proposed / draft refused while hr_gate <> 'clear' or external unaccepted (409).
  'hr_gate_blocked',
  // 1579: Capture switch is OFF for this company (409).
  'capture_off',
  // 1189 (W4-7b): a non-supplier category (salaries, VAT, rent...) on an LCN book; categories are for cheques only (400).
  'category_not_on_lcn',
  // 1250-1255 (W5-7 customer portal): portal switch is off (409); portal unavailable / blocked company (503).
  'portal_disabled',
  'portal_unavailable',
  // 1401-1404 Calculateur de devis (409): the calculation is frozen (its quote was sent); a calculator-backed draft quote
  // is edited from the calculator (or detached); lines to correct / costs missing / nothing visible / over 200 customer
  // lines block the quote; under the minimum margin (owner confirms, others refused); the customer changed since the
  // quote was made.
  'calc_frozen',
  'calc_linked',
  'calc_lines_to_fix',
  'calc_costs_missing',
  'calc_nothing_to_show',
  'calc_too_many_lines',
  'calc_margin_low',
  'calc_basis_ttc',
  'calc_list_vat_missing',
  'calc_customer_changed',
  'calc_budget_not_empty',
  'calc_group_sections',
  'calc_project_required',
  'calc_purchase_incomplete',
  'calc_unit_unknown',
  'calc_unallocated_cost',
  // 1483 (bank letters, 409): the payments of one ordre de virement are debited from different bank accounts; a payment
  // that is not a supplier transfer; a payment with no debit account; a payment already in an ordre de virement
  // (its number is the detail). A missing / wrong RIB reuses rib_missing / rib_invalid (the supplier is the detail).
  'mixed_debit_accounts',
  'not_a_transfer',
  'debit_account_missing',
  'already_in_letter',
  // 1483: a reprint when the debit account's RIB is no longer the one the letter was made with (409; the account label is the detail).
  'rib_changed',
  // 0550: test companies cannot enable live ledger, outbound delivery, or external AI/voice connectors.
  'test_company_ledger_disabled',
  'test_company_delivery_disabled',
  'test_company_connectors_disabled',
] as const;

export const API_ERROR_CODES: readonly string[] = [...new Set<string>([...API_ONLY_CODES, ...DB_CODES])];
export type ApiErrorCode = (typeof API_ONLY_CODES)[number] | (typeof DB_CODES)[number];
