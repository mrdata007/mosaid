// Only reviewed business tables may enter a copy. New tenant tables must be classified first.
// Shared dictionaries (CGNC, plan tiers, official Marchés notices, etc.) stay in place.
export const copyTables = `
app.onboarding_flags app.vat_deduction_checkpoints
app.cgi_arf_changes app.cgi_arf_history app.ledger_cash_count_explanations app.vat_cash_loss_receipts app.vat_sales_basis_carry app.vat_sales_basis_review
stock_destruction_evidence
activity_types ai_proposals attachement_lines attachements attendance_days attendance_sheets
bank_accounts bank_balance_entries bank_deposit_lines bank_deposits bank_matches bank_statement_lines bank_statements
batches cash_movements cash_recurring_items cash_registers chantiers company_drive_retention company_industries company_legal_details company_letterheads company_onboarding_metadata
company_qualifications company_roles company_sectors company_storage contract_amendments contract_price_lines
contact_directory contact_classifications
contract_receptions contract_term_sets contracts cost_basis_switch_lines cost_basis_switch_project_adjustments cost_basis_switches crm_lost_reasons crm_stages crm_tags customer_item_prices customer_refund_lines customer_refunds customers
decompte_adjustments decompte_lines decomptes delivery_note_lines delivery_notes delivery_return_lines delivery_returns
delivery_zones discount_limits document_counters document_date_guards drive_document_tags drive_document_versions
drive_documents drive_folder_access drive_folders drive_tag_categories drive_tags drive_workspace_actions employees expense_categories expenses
files fiscal_periods fiscal_years guarantees import_refs capture_results inbox_item_files inbox_items invoice_holdbacks invoice_lines invoices
item_barcodes item_catalog_costs item_costs item_default_sale_vat item_sale_prices item_unit_conversions items ledger_account_rules ledger_accounts ledger_document_options
ledger_entries ledger_item_natures ledger_journals ledger_line_accounts ledger_lines ledger_opening_vat ledger_settings
marche_folders marche_invoice_links marche_products ledger_source_events ledger_source_line_postings ledger_vat_settings_history ledger_vat_withholdings locations material_usages
opportunities opportunity_tags payment_allocations payment_clock_suspensions payment_clocks payment_status_history payments
bounced_settlements received_instrument_endorsement_returns received_instrument_endorsements received_instrument_protests
price_list_rules price_lists product_steps production_runs products project_budget_lines project_budgets project_cost_lots
project_lots project_tag_links project_tags project_task_assignees project_task_stages project_task_tag_links project_tasks
projects purchase_order_lines purchase_orders quote_lines quotes receipt_lines receipts record_activities record_notes
rep_scopes role_permissions run_step_totals sales_order_lines sales_orders service_orders site_request_lines site_requests
step_events stock_counts stock_count_lines stock_count_line_costs stock_levels stock_movements supplier_return_lines supplier_returns supplier_invoice_lines supplier_invoices suppliers tender_ai_proposals stock_transfers stock_transfer_lines
tender_history_entries tender_lots tender_notice_marks tender_price_lines tender_pv_revisions tender_reco_profiles
tender_reco_terms tender_requirement_templates tender_requirements tenders text_check_batches text_checks timesheet_lines units vat_rates
app.vat_posted_dual_classes vat_returns worker_proposal_ids worker_proposals`
  .trim()
  .split(/\s+/);

export const skippedTables = {
  'Seats, access, personal subscriptions and devices': [
    'memberships',
    'owner_transfers',
    'enrolled_devices',
    'chantier_members',
    'project_collaborators', // The roster references source company memberships, never clone test seats into it.
    'record_followers',
    // 1628 Messages: private words between people of the source company (their files are left out too)
    'team_chats',
    'team_chat_members',
    'team_chat_messages',
    'team_chat_files',
    'team_chat_monitor_log',
    'team_chat_push', // 1629: the phones of the source company's people
    'record_note_tells', // 1631: who was told of a note there
    'assistant_alert_phones', // 1634: the phones of the source company's people, and what each was last told
    'assistant_alert_state',
    'contact_connections', // 1635: one person's Google key and unsorted phone book never follow a copy
    'contact_connect_states',
    'found_contacts',
    'found_contact_origins',
    'mail_member_prefs',
    'crm_teams', // Members and leaders refer to the original company's user IDs.
    'app.weekly_money_subscriptions', // Verified personal opt-ins never follow a company copy.
    'tender_reco_alerts',
    'tender_reco_visits',
    // tender agent V1 (0697): one person's reports on an AI tag of the source company (reason codes); not copied
    'tender_notice_ai_reports',
    'voice_chat_sessions',
    'voice_consents',
    // 1130: one person's acceptance of a CGU / privacy / AI data / guidelines text (legal evidence of that person); never copied
    'terms_acceptances',
    'voice_name_clips',
    // W5-7 (1251, 1254): third-party client portal contacts and explicit document shares never enter a test copy.
    'portal_contacts',
    'portal_shared_documents',
    // 1320 (PIN reduction): one person's PIN-free day totals and ONCE grant (security state of that person); never copied.
    'pin_free_totals',
    'pin_grants',
  ],
  'Audit, security, usage and operational history': [
    'audit_log',
    'export_log',
    'client_events',
    'cgi_write_warnings',
    'company_plan_events',
    'company_plan_tier_events',
    'drive_events',
    'portal_events',
    'ledger_activations',
    'ledger_period_events',
    'ai_calls',
    'ai_corrections',
    'ai_tool_calls',
    'ai_usage',
    'app.ai_credit_holds',
    'app.ai_credit_ledger',
    // 1588: one-time backfill audit ledger for exact undo; never copied into a cloned company.
    'migration_1588_added_units',
  ],
  // 1391 (paid subscriptions): what a company owes and paid RISMA (plan choice, payments, their invoices) belongs to the live
  // company only; a test copy never inherits a payment or an invoice (its paid_until / grace_until are nulled in
  // company-copy-data.ts, so a copy is never read-only because of a subscription).
  'Subscription billing of RISMA to the live company': [
    'app.company_subscriptions',
    'app.tenant_subscriptions',
    'app.ai_credit_packs',
    'app.ai_credit_periods',
    'app.subscription_payments',
    // 1455: the log of the billing e-mails sent to the owner (one row per company and event): never copied
    'app.billing_mail_log',
  ],
  // 1494 (module switches): which modules Mosaid staff turned off for the live company is a platform setting of that
  // company, not business data; a test copy starts with every module on (no row = ON).
  'Platform settings set by Mosaid staff': ['company_modules'],
  'Raw import staging, queues and commercial leads': [
    'import_jobs',
    'import_job_rows',
    'drive_purge_queue',
    'mail_outbox',
    'collection_reminders',
    'collection_reminder_invoices',
    'app.money_contacts', // Private conversations and promises never follow a company copy.
    'app.money_email_claims', // A one-use approval and its outbox receipt stay in the source company.
    'demo_requests',
    // 1610: the free guide 2027 leads (Mosaid's own mailing list, no company): never copied
    'auth.guide_leads',
    // 1457: e-mail events waiting for n8n (welcome, payment, new device, demo lead ...): one person's and one company's mail trail; never copied
    'app.lifecycle_event_outbox',
    'app.lifecycle_candidates',
  ],
  'Reset for the test company': [
    'ai_budgets',
    'ai_doc_switches',
    'company_ai_doc_packs',
    'mail_settings',
    'collection_settings',
    'collection_pauses',
    'company_file_keys',
    'face_placeholders',
    'app.test_companies',
    'app.company_record_actors',
    'app.finance_agent_rollout',
    'finance_agent_settings',
    'finance_agent_runs',
    'finance_letters',
    'finance_alerts',
    'finance_alert_overflow',
    'finance_mutes',
    'finance_own_rules',
    // W5-5c (1221): public upload links belong to the live company; a test copy starts with none
    'inbox_upload_links',
    // 1581/1584: verified WhatsApp sender links, inbound dedup and pending media queue belong to the live company; a test copy starts with none
    'whatsapp_sender_links',
    'whatsapp_inbound_messages',
    'whatsapp_pending_media',
    // 1310: Mosaid IA proposals wait for a person of the live company; a test copy starts with none
    'ai_drafts',
    // 1553: only the live company reviews OD suggestions. Posted entries are copied separately.
    'ledger_od_drafts',
    // 1535: Mosaid IA agent threads, traces and pending actions belong to the live company's users; a test copy starts with none
    'agent_threads',
    'agent_steps',
    'agent_pending_actions',
    'agent_training_traces',
    // 1300: AI-proposed customer payments waiting for a person belong to the live company; a test copy starts with none
    'customer_payment_proposals',
    // 1401 Calculateur de devis: the company's calculations, rate card, own templates / library rows and settings start
    // empty in a test copy (a calculation links quotes, customers and items of the live company)
    'calc_estimates',
    'calc_variables',
    'calc_groups',
    'calc_sections',
    'calc_lines',
    'calc_quote_links',
    'calc_project_links',
    'calc_run_links',
    'calc_purchase_links',
    'calc_tender_links',
    'calc_tender_sections',
    'calc_quote_line_map',
    'calc_attachments',
    'calc_rates',
    'calc_settings',
    'calc_templates',
    'calc_libraries',
    'calc_library_rows',
    // 1419 supplier price lists: the company's own dated snapshots (and the list each calculation looks at) start empty in a test copy
    'calc_price_lists',
    'calc_price_list_rows',
    'calc_price_list_choice',
    // 1440 Mosaid IA of the calculator: the run log (replay + budget reservation) starts empty in a test copy
    'calc_ai_runs',
  ],
  // Physical leaf numbers and reservations belong to the source company. A test company opens its own books.
  'Cheque and LCN register': [
    'instrument_books',
    'instrument_leaves',
    'instrument_layouts',
    'printer_profiles',
    'print_jobs',
    'issued_instruments',
    'issued_instrument_allocations',
    'issued_instrument_bank_links',
  ],
  // 1483 Bank letters: the numbered OV / DC series, their prints and the suppliers' RIBs belong to the source company
  // (real bank details; a test copy makes its own letters and starts a new series).
  'Bank letters (numbered series and supplier RIBs)': [
    'supplier_bank_details',
    'bank_letters',
    'bank_letter_prints',
    'bank_letter_payments',
  ],
  // Payroll C2 (0952-0954): personal pay data and the sealed RIB never enter a copy. The copy starts
  // with payroll off; turning it on seeds the rubrics again.
  'Payroll (personal pay data)': [
    'payroll_settings',
    'pay_rubrics',
    'employee_pay_terms',
    'app.project_attendance_pay_rates',
    'app.project_attendance_card_rates',
    'employee_pay_facts',
    // Payroll C4 (0956): pay runs and their per-person rows (typed input, engine inputs, preview)
    'pay_runs',
    'pay_run_employees',
    // Payroll C6 (0959): payslips, their lines, and the run's aggregated ledger lines (the copy's ledger keeps the
    // entries already written; nothing is pending for it)
    'payslips',
    'payslip_lines',
    'ledger_pay_run_events',
    // Payroll C7 (0976): the payslip mentions frozen at the first print
    'payslip_mentions',
    // W4-4 (1030-1031): occasional payees (CIN, sealed RIB), their payments and the payments' ledger-side lines
    'occasional_payees',
    'occasional_payments',
    'ledger_occasional_payment_events',
    // 1032: the payees' name tokens that flag a bank line as personal
    'occasional_payee_name_tokens',
    // Payroll C8 (1000-1003): mid-month advances, recoveries, run payments, transfer batches and settlement events
    'salary_advances',
    'salary_advance_recoveries',
    'pay_run_payments',
    'payroll_transfer_batches',
    // 1171 (P1-12): the owner's voids of exported transfer files
    'payroll_transfer_batch_voids',
    'ledger_payroll_settlement_events',
    // 1120: the CNSS préétablis (names, CNSS numbers, family allowances), their lines, and the declarations handed out
    'cnss_preetablis',
    'cnss_preetabli_lines',
    'pay_declarations',
    // Payroll C11 (1110): the declarant of the salary declaration, the employees' declaration identity, the IR payments
    'payroll_dts_declarants',
    'employee_pay_identities',
    'payroll_ir_remittances',
    // Payroll C11 (1110): who took the DTS file out (user, time, year, format, counts)
    'payroll_dts_exports',
    // 1177: the opening year to date of a mid-year start (what the earlier payroll paid and withheld)
    'payroll_opening_ytd',
  ],
} as const;
