// The explicit list of read ops (no write), shared by registry-meta.test.ts (a read needs no app.*
// write call) and setup-ops.test.ts (a read runs for a read-only company, 0060).
// An op is a read when its name starts with one of these; everything else is a write.
export const READ_PREFIXES = ['me.', 'devices.list', 'plan.status'];
// Task 4 reads (fixed SELECTs on tables under RLS, or on an app.* read function).
export const READ_OPS = new Set([
  'projects.calc_compare',
  'projects.calc_margins',
  'purchase_orders.calc_plan',
  'products.cost_for_calc',
  // Ledger Task 14 (0230-0243): reads only; the dry run ledger.activate_check is a WRITE (never commits) and is not here
  'ledger.accounts',
  'ledger.journals',
  'ledger.entries',
  'ledger.entry_get',
  'ledger.account_lines',
  'ledger.bank_reconciliation',
  'ledger.bank_lines',
  'ledger.trial_balance',
  'ledger.partner_ledger',
  'ledger.balance_sheet',
  'ledger.cpc',
  'ledger.vat_return',
  'ledger.vat_history',
  'ledger.vat_review',
  'ledger.vat_deductions',
  'ledger.vat_deductions_csv',
  'ledger.od_drafts',
  'ledger.periods',
  'ledger.checks',
  'ledger.partner_checks',
  'ledger.close_checklist',
  'ledger.rules',
  'ledger.settings',
  // 0242 (expenses)
  'expenses.list',
  'expenses.get',
  'expenses.categories',
  // 0224 (internal, MCP read tools only)
  'connectors.produced_items',
  'people.list',
  // Payroll C2 (0952-0954): reads behind the payroll guard
  'payroll.employee_profile',
  'payroll.rubrics_list',
  'payroll.settings_list',
  // Payroll C4 (0956-0958)
  'payroll.run_get',
  'payroll.runs_list',
  // Payroll C6 (0959-0961)
  'payroll.payslips_list',
  // Payroll C8 (1000-1003)
  'payroll.payment_sources',
  'payroll.advances_list',
  'payroll.advance_get',
  'payroll.run_payments_list',
  'payroll.transfer_batches_list',
  // W4-4 (1030-1031): occasional outside workers
  'payroll.occasional_get',
  'payroll.occasional_list',
  'payroll.occasional_payees_list',
  'payroll.occasional_rate',
  'payroll.occasional_year',
  // 1120: CNSS e-BDS
  'payroll.cnss_month',
  // Payroll C11 (1110-1111): the annual salary declaration (DGI état 9421)
  'payroll.dts_communes',
  'payroll.dts_declarant',
  'payroll.dts_identities',
  'payroll.ir_remittances',
  'payroll.dts_year',
  // 1177: the opening year to date of a mid-year start
  'payroll.opening_ytd_list',
  // 0201 (automatic e-mails)
  'customers.get_mail',
  // 0202
  'mail.settings_get',
  'mail.prefs_get',
  'mail.outbox_list',
  // W5-3 (1200-1202)
  'collection.settings_get',
  'collection.queue',
  'money.receivables',
  'money.receivable_check',
  'collection.prepare',
  'customers.late_status',
  // 0156
  'notices.mine',
  'recovery.get',
  // 0194 S4
  'notices.owner_admins',
  'notices.owner_not_activated',
  'account.get',
  // 0106
  'company.legal_get',
  // 1591 (S5)
  'company.preview_legal',
  // 1086
  'company.owner_transfer_get',
  // 2026-12-22 (first invoice number)
  'company.invoice_numbering',
  // 0728 (W3-A5)
  'company.cost_basis_switch_preview',
  'company.cost_basis_switch_get',
  'company.cost_basis_switch_lines',
  'enrolments.list',
  // 0790 (PWA install switch)
  'install_app.status',
  // W5-2 (1190-1192) cash forecast reads
  'cash_forecast.get',
  'money.bank_gaps',
  'money.cash_thirteen_weeks',
  'cash_recurring.list',
  'roles.list',
  'roles.assignable',
  'employees.faces',
  'employees.list',
  'units.list',
  'items.list',
  'locations.list',
  'products.list',
  'runs.open',
  // 0150 (shop floor)
  'shopfloor.board',
  'usages.to_confirm',
  // W2-E (0681): the lots of an item for the office's picker
  'usages.lots',
  // 0102 (SP1)
  'transfers.get',
  'files.get',
  // 0198
  'files.face_placeholder',
  // Plan 4b S1
  'customers.list',
  'checks.waiting',
  // L2 verification (2026-11-26)
  'checks.page',
  'checks.count',
  'checks.bulk_ids',
  'vat.rates',
  'quotes.list',
  'quotes.get',
  'orders.list',
  'orders.get',
  // Plan 4b S2 + aggregates
  'deliveries.list',
  'deliveries.get',
  // 0168 bon de retour
  'delivery_returns.list',
  'delivery_returns.get',
  'invoices.list',
  'invoices.get',
  // W2-A (0654): which mention is missing, and whose
  'invoices.missing_mentions',
  // 0773 (Block B5): which pre-posting check(s) are missing
  'invoices.missing_checks',
  // 0946 (FW1): the number a draft would get if confirmed now
  'invoices.next_number',
  'quotes.aggregate',
  'orders.aggregate',
  'quotes.calendar',
  'quotes.margin_analysis',
  // Plan 4b W12a chatter reads
  'chatter.summary',
  // 1628 Messages (monitor_thread writes its log line)
  'company.team_chat',
  'team_chat.get',
  'team_chat.list',
  'team_chat.monitor_list',
  'team_chat.monitor_log',
  'team_chat.people',
  'team_chat.push_key',
  'team_chat.state',
  'team_chat.thread',
  'team_chat.work',
  'team_chat.work_people',
  'chatter.thread',
  'activities.for_record',
  'money.director_access',
  'money.finance_weekly',
  'money.finance_weekly_rows',
  'activities.mine',
  'activities.my_summary',
  'activity_types.list',
  'followers.list',
  'members.pick',
  // Plan 4b V9 (internal, PDF route)
  'documents.legal',
  'documents.legal_purchase',
  'documents.tender_bordereau', // MP1b (0103)
  'documents.letterhead', // 1605 (internal, PDF routes)
  'documents.bank_deposit_pdf', // W4-7b (remittance slip PDF)
  // Comptabilité reads
  'payments.list',
  'supplier_payments.list',
  'payments.get',
  // 1601: customer refunds
  'customer_refunds.options',
  'customer_refunds.list',
  // 1300: proposed customer payments
  'payments.proposals',
  'payments.proposal_get',
  'supplier_payments.get',
  'bills.list',
  'bills.get',
  'receivables.aging',
  'payables.aging',
  'vat.summary',
  'vat.recoverable_expenses',
  'cash.registers',
  // Achats reads
  'suppliers.list',
  'purchase_orders.list',
  'purchase_orders.get',
  'receipts.list',
  // L3 stock (2026-11-26)
  'stock_counts.list',
  'stock_counts.get',
  'stock_lots.list',
  // 0741: first count of an imported company
  'stock_counts.lines',
  'stock_counts.area_options',
  'stock.first_count_progress',
  // W2-C (0666): the Avoir dialog's lots
  'credit_notes.return_lots',
  'supplier_returns.list',
  'supplier_returns.get',
  'supplier_returns.remaining',
  'supplier_returns.credit_links',
  'receipts.get',
  'purchase_orders.remaining',
  // Inventaire + Fabrication reads
  'stock.on_hand',
  'stock.by_location',
  'stock.items',
  'stock.reorder',
  'stock.moves',
  'stock.openings',
  'transfers.list',
  'batches.list',
  'batches.suggest',
  'runs.list',
  'runs.get',
  'products.get',
  // Plan 4b verdict V4 (Brief A)
  'customers.get',
  'orders.calendar',
  // Plan 4b V6 Produits
  'items.get',
  // Drive (0064)
  'drive_actions.list',
  'drive_folders.list',
  'drive_folders.get',
  'drive_folders.roles',
  'drive_documents.list',
  'drive_documents.aggregate',
  'drive_documents.get',
  'drive_versions.list',
  'drive_tags.list',
  'drive_events.list',
  'drive.usage',
  'drive.record_documents',
  'drive.retention',
  // A3b (0076)
  'invoices.aggregate',
  'checks.get',
  'suppliers.get',
  'accounting.dashboard',
  'accounting.invoice_gaps',
  // A3c Achats reads
  'purchase_orders.kpis',
  'purchase_orders.aggregate',
  'purchase_orders.calendar',
  'items.purchase_history',
  // Chantiers (0079)
  'chantiers.list',
  'chantiers.aggregate',
  'chantiers.get',
  'chantiers.progress',
  'chantiers.costs_by_lot',
  'project_lots.list',
  'site_requests.list',
  'site_requests.get',
  // Projets (0066)
  'projects.list',
  'projects.aggregate',
  'projects.get',
  'projects.collaborators',
  'projects.sheet',
  'projects.cost_lines',
  'projects.journal',
  'project_tags.list',
  'task_stages.list',
  'tasks.list',
  'tasks.aggregate',
  'tasks.calendar',
  'tasks.get',
  'timesheets.list',
  'timesheets.aggregate',
  // CRM (0145)
  'opportunities.list',
  'opportunities.aggregate',
  'opportunities.get',
  'opportunities.calcs',
  'contact_classification.get',
  'contact_directory.list',
  'crm_stages.list',
  'crm_lost_reasons.list',
  'crm_tags.list',
  'crm_teams.list',
  // Pointage (0080)
  'attendance.sheet_get',
  'attendance.list',
  'attendance.my_sites',
  'attendance.month',
  'attendance.without_cnss',
  'attendance.export',
  'workers.proposals',
  'workers.list',
  'workers.identity_check',
  // 0198
  'employees.missing_photo',
  // Marchés publics (0068)
  'tenders.list',
  'tenders.aggregate',
  'tenders.calendar',
  'tenders.get',
  'public_buyers.list',
  'tender_requirements.list',
  'tender_templates.list',
  'tender_lines.list',
  'guarantees.list',
  'guarantees.get',
  // MP3 (0130-0134): contracts and décomptes
  'contracts.list',
  'contracts.get',
  'contract_term_sets.list',
  'contract_lines.list',
  'service_orders.list',
  'amendments.list',
  'receptions.list',
  'attachements.list',
  'attachements.get',
  'decomptes.list',
  'decomptes.get',
  'holdbacks.list',
  'public_payments.list',
  'company_qualifications.list',
  'vault.expiring',
  // 0135
  'tender_notices.list',
  'tender_notices.get',
  'tender_notices.match_link',
  'tender_notices.status',
  // 0180 (Marchés recommendations R1)
  'marche_folders.candidates',
  'marche_folders.clients',
  'marche_folders.expenses',
  'marche_folders.get',
  'marche_folders.invoices',
  'marche_folders.list',
  'marche_folders.products',
  'marches_reco.profile_get',
  'marches_reco.list',
  'marches_reco.get',
  'notice_ai.get',
  'marches_reco.paper_alerts',
  'marches_reco.capacity',
  'marches_reco.digest',
  'marches_reco.similar',
  'marches_reco.alerts_list',
  // 0181 (R3)
  'marches_reco.history_list',
  'marches_reco.patterns',
  'marches_reco.price_position',
  // 1627
  'marche_folders.candidates',
  'marche_folders.clients',
  'marche_folders.expenses',
  'marche_folders.get',
  'marche_folders.invoices',
  'marche_folders.list',
  'marche_folders.products',
  // 1626
  'marches_reco.overview',
  'marches_reco.market',
  'marches_reco.contracts',
  // Wholesale (0088 / 0089)
  'items.packaging',
  // 0721 W3-C (GA-04): the document lines' product picker and item names
  'items.pick',
  'items.names',
  'packagings.list',
  'barcodes.list',
  'items.find_by_code',
  'price_lists.list',
  'price_lists.get',
  'price_lists.preview',
  'customer_prices.list',
  'prices.for_line',
  'discount_limits.list',
  // Wholesale G5 (0167)
  'money.tax_social',
  'money.instrument_exposure',
  'money.margins',
  'instruments.list',
  'instruments.rejection_reasons', // W4-7b (1185)
  'instruments.totals', // 1486
  'instruments.alerts', // W4-7b (1187)
  'money.weekly',
  'money.weekly_rows',
  'money.weekly_email',
  'bank_deposits.list',
  'bank_deposits.get',
  'customers.statement',
  'bills.late_list',
  'instrument_books.accounts',
  'instrument_books.list',
  'instrument_books.get',
  'issued.bank_line_candidates',
  'issued.get',
  'issued.list',
  'issued.document_reserved',
  'issued.non_supplier_categories', // W4-7b (1186)
  'issued.duplicate_candidates', // 1484
  // Wholesale G3 (0165)
  'customers.exposure',
  'customers.credit_check',
  'customers.credit_colour',
  'customers.credit_hold',
  'rep.credit_holds',
  // Wholesale G4 (0166)
  'delivery_zones.list',
  'rep_scopes.list',
  'rep.customers',
  'rep.quotes',
  'rep.orders',
  'rep.quote_get',
  // Voice (0110)
  'voice.status',
  // Parler à Said (0225)
  'voice_chat.status',
  // Mosaid IA text chat (0850)
  'ai.credits_status',
  'text_chat.status',
  // 1130: the sign-in gate, one text, Paramètres > Documents acceptés
  'terms.pending',
  'terms.text',
  'terms.overview',
  // AI connectors (0098)
  'ai_connectors.settings',
  'ai_connections.list',
  'ai_connections.mine',
  'ai_tool_calls.list',
  // Boîte de réception (0115, 1220-1222)
  'inbox.list',
  'inbox.counts',
  'inbox.get',
  'inbox.bill_arithmetic',
  'inbox.bin_list',
  'inbox_public.status',
  'inbox_links.list',
  // Capture (1579/1582)
  'capture.status',
  'capture.list',
  'capture.get',
  'capture.accuracy',
  // WhatsApp sender links (1581/1584)
  'whatsapp.status',
  'whatsapp.my_links',
  'whatsapp.links_list',
  // Marchés AI (0140 / 0141)
  'ai_proposals.list',
  'ai_proposals.get',
  'ai.budget',
  'ai.usage_summary',
  // Imports (0195)
  'imports.targets',
  'imports.list',
  'imports.get',
  'imports.rows',
  'partners.index',
  // sage-task-1
  'bank_accounts.list',
  // plans
  'plan.summary',
  'plan.legacy',
  // 1455: the owner's RISMA invoice data (a read)
  'plan.invoice_print',
  // 0130: the contract's dossier (STABLE)
  'contracts.dossier',
  // sage-task-3
  'bank_statements.list', 'bank_statements.lines', 'bank_statements.proposals',
  'bank_statements.accounts', 'bank_statements.matches',
  // Onboarding
  'onboarding.status', 'company.onboarding_get', 'company.letterhead_get', 'company.industry_get',
  // 0329: the saved Art. 193 flag of a money write
  'payments.write_warning',
  // 1614: what a payment would withhold
  'fiscal.withholding_advice',
  // 0706-0710: Finance agent V1 reads (per-reader projections, never raw facts)
  'finance_agent.status',
  'finance_letters.latest',
  'finance_letters.list',
  'finance_letters.get',
  'finance_alerts.list',
  'finance_alerts.get',
  'finance_alerts.count',
  // W5-7 Customer portal company-side reads (1251-1255)
  'portal.contacts_list',
  'portal.shared_documents_list',
  'portal.events_list',
  // 1210-1212: W5-4 Tender bid price help (read-only)
  'tenders.bid_price_help',
  'company.bid_price_help_status',
  // 1310: Mosaid IA drafts (STABLE reads)
  'ai_drafts.list',
  'ai_drafts.get',
  // 1535: Mosaid IA agent runtime (STABLE reads; the internal writes are not reads)
  'agent.threads_list',
  'agent.thread_get',
  'agent.action_get',
  // 1400-1407 Calculateur de devis (calc.quote_preview: a dry run rolled back inside the function; on a read-only
  // transaction it answers the line maths without the writer)
  'calc.home',
  'calc.list',
  'calc.get',
  'calc.for_quote',
  'calc.refresh_costs',
  'calc.quote_preview',
  'calc.items',
  'calc.purchase_prices',
  'calc.unvalued_items',
  'calc.own_hints',
  'calc.price_base',
  'calc.price_lists',
  'calc.price_list_rows',
  'calc.attachments',
  'calc.stats',
  'calc.annex_map',
  // 1423: versions and compare read the stored amounts
  'calc.versions',
  'calc.compare',
  'calc_templates.list',
  'calc_libraries.list',
  'calc_libraries.rows',
  'calc_rates.list',
  'calc_rates.amounts',
  'calc_settings.get',
  // 1442: the proposals of Mosaid IA (calc_ai.old_prices reads the newest printed price of a supplier)
  'calc_ai.state',
  'calc_ai.drafts',
  'calc_ai.old_prices',
]);
export const isRead = (name: string) => READ_OPS.has(name) || READ_PREFIXES.some((p) => name.startsWith(p));
