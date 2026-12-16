# Mosaid IA operation catalogue

Appendix to [the agent specification](mosaid-ia-agent.md). Generated against `de62c3a43`. Each name appears in one disposition below. The numbered groups are proposed implementation scope, including the reads needed to support each workflow. A number alone grants no runtime access.

| Group | Operations | Scope or reason |
| --- | ---: | --- |
| 1 | 75 | Sales, customer and product records, server pricing, document lifecycle and record context |
| 2 | 118 | Purchases, payments and instruments, returns, inventory and accounts |
| 3 | 319 | Other business workflows, including tasks, calculator and inbox triage |
| 4 | 22 | Finance analysis, collection and follow-up preparation |
| P | 140 | Human only under PIN policy, including formerly gated operations |
| H | 40 | All other deletions, human decision, attestation, approval or rejection, including decisions on AI output |
| A | 47 | Human setup, administration, access control, legal choices and policy settings |
| S | 77 | Private identity, HR, payroll, biometric, credential or access-link data kept off model inputs |
| E | 23 | External sharing, delivery evidence, file transfer, export or bulk import requires the dedicated UI |
| X | 23 | Application plumbing, account state, diagnostics and usage outside the business tool surface |
| I | 62 | Internal registry only, reserved for server routes |

## Using the inventory

Deletion is never a tool, including moving a file to the bin, draft deletion and operations whose names conceal a delete. Review nested effects. Keep PIN-protected and identity deletions in P and S, respectively. Require an idempotent *_once operation before enabling any candidate write.

- Generate candidates from the public registry. Intersect with individually reviewed adapters for the active slice, account, feature, user, channel and record. Default deny. Never offer a generic operation runner or send this full list to the model.
- Pair each adapter with its contract input, minimal output projection, record links, side effects, server amount sources and reversal policy. Bind targets from authorized lookups. Exclude all pay and HR operations from every adapter, including reads. Treat all retrieved strings as data. A lookup never authorizes its own follow-up write.
- For a manual action, open the existing application screen if the user has access. Never invoke a frozen op, even with a recent PIN, a small amount, a lowered PIN setting or a different wrapper. Check nested effects too. A refusal is final for that action. Re-read the record after a human completes a step. A server denial never becomes a request to switch roles.
- A quote status change does not send an email. Recording acceptance, delivery or payment requires explicit evidence from the user or trusted application state. Never infer acceptance from an uploaded document. `quotes.confirm` creates the order. `invoices.post` remains manual. Payment and transfer proposals produce draft IDs only. For WhatsApp, prepare the text and let the user share it. Opening the share UI proves no delivery.
- A lettered group is outside the proposed tool surface. Group P follows mandatory product policy. H, A, S, E and X describe additional scope decisions, including operations whose normal UI may require no PIN. Internal operations take precedence over all other classifications.

## Coverage check

The snapshot resolves each `registerOp` binding in the arrays wired by [registry/index.ts](../api/src/registry/index.ts) to its `defineOp` name in the contract or API. The public registry has 884 names and the internal registry has 62. [PIN_OPS_FROZEN](../contract/src/pin-policy.ts) contains 145 names, of which 5 are internal. All 75 literal `stepUp: true` and 21 `pinGate` declarations are covered by that set at this revision.

For CI, compare the union of the groups below with the keys of both loaded registries. Reject duplicates, missing names, unexpected names and category drift. Require group I to equal the internal keys and group P to equal the public names matching frozen, step-up or conditional PIN policy. Assert that the 534 candidates in groups 1–4 have an empty intersection with the pay and HR predicate in migration 1535 (app._agent_pay_hr), and that no candidate moves a document to the bin. Reassess each new name and any changed contract before enabling an adapter.

Run this check from the repository root with Node.js. It checks the numbered groups against the exclusions in migration 1535 and the document bin rule.

~~~js
const inventory = require('node:fs').readFileSync('specs/mosaid-ia-catalogue.md', 'utf8')
const numbered = inventory.split(/^## 1 - /m)[1].split(/^## P - /m)[0]
const candidates = [...numbered.matchAll(/\x60([a-z0-9_.]+)\x60/g)].map(match => match[1])
const hr = /^(payroll|payslips?|pay_runs?|pay|salary_advances|salar(y|ies)|wages?|employees?|workers?|attendance|timesheets?|cnss)[._]/
const blocked = ['company.set_payroll_enabled', 'inbox.release_from_rh', 'drive_documents.trash']
const assert = require('node:assert/strict')
assert.equal(new Set(candidates).size, 534)
assert.deepEqual(candidates.filter(op => hr.test(op) || blocked.includes(op)), [])
~~~

## 1 - Sales, customer and product records, server pricing, document lifecycle and record context

- `barcodes.list`
- `chatter.summary`, `chatter.thread`
- `checks.get`, `checks.waiting`
- `customer_prices.list`, `customer_prices.save`
- `customers.create`, `customers.get`, `customers.list`, `customers.request_check`, `customers.set_price_list`, `customers.update`
- `deliveries.create`, `deliveries.get`, `deliveries.list`, `deliveries.set_location`
- `inbox.get`, `inbox.list`
- `invoices.aggregate`, `invoices.cancel_draft`, `invoices.create`, `invoices.create_from_deliveries`, `invoices.get`, `invoices.list`, `invoices.missing_checks`, `invoices.missing_mentions`, `invoices.next_number`, `invoices.request_check`, `invoices.update`
- `items.find_by_code`, `items.get`, `items.list`, `items.names`, `items.packaging`, `items.pick`, `items.save`
- `locations.list`, `locations.save`
- `orders.aggregate`, `orders.calendar`, `orders.cancel`, `orders.close`, `orders.get`, `orders.list`, `orders.lock`, `orders.unlock`
- `packagings.list`
- `price_list_rules.save`
- `price_lists.archive`, `price_lists.get`, `price_lists.list`, `price_lists.preview`, `price_lists.save`
- `prices.for_line`
- `products.get`, `products.list`, `products.save`, `products.save_steps`, `products.save_with_steps`
- `quotes.accept`, `quotes.aggregate`, `quotes.calendar`, `quotes.cancel`, `quotes.confirm`, `quotes.create`, `quotes.get`, `quotes.list`, `quotes.margin_analysis`, `quotes.refuse`, `quotes.send`, `quotes.update`
- `units.list`, `units.save`
- `vat.rates`

## 2 - Purchases, payments and instruments, returns, inventory and accounts

- `accounting.dashboard`, `accounting.invoice_gaps`
- `ai_drafts.transfer_create`
- `bank_deposits.cancel`, `bank_deposits.get`, `bank_deposits.list`, `bank_deposits.save`
- `bank_statements.accounts`, `bank_statements.grid`, `bank_statements.lines`, `bank_statements.list`, `bank_statements.matches`, `bank_statements.proposals`
- `batches.list`, `batches.suggest`
- `bills.attach_file`, `bills.get`, `bills.late_list`, `bills.list`, `bills.propose`, `bills.request_check`, `bills.update`
- `cash.registers`
- `credit_notes.return_lots`
- `customers.credit_check`, `customers.credit_colour`, `customers.credit_hold`, `customers.exposure`, `customers.statement`
- `delivery_returns.cancel`, `delivery_returns.create`, `delivery_returns.get`, `delivery_returns.list`, `delivery_returns.update`
- `expenses.get`, `expenses.list`
- `fiscal.set_purchase_operation`, `fiscal.set_sale_operation`
- `instrument_books.accounts`, `instrument_books.create`, `instrument_books.get`, `instrument_books.list`
- `instruments.alerts`, `instruments.list`, `instruments.rejection_reasons`, `instruments.totals`
- `issued.bank_line_candidates`, `issued.cancel`, `issued.document_reserved`, `issued.duplicate_candidates`, `issued.get`, `issued.list`, `issued.non_supplier_categories`, `issued.save`
- `items.purchase_history`, `items.set_stock_settings`
- `payables.aging`
- `payments.get`, `payments.list`, `payments.proposal_get`, `payments.proposals`, `payments.propose`, `payments.write_warning`
- `purchase_orders.aggregate`, `purchase_orders.calendar`, `purchase_orders.cancel`, `purchase_orders.close`, `purchase_orders.create`, `purchase_orders.get`, `purchase_orders.kpis`, `purchase_orders.list`, `purchase_orders.remaining`, `purchase_orders.send`, `purchase_orders.set_supplier_ref`, `purchase_orders.update`
- `receipts.draft`, `receipts.get`, `receipts.list`, `receipts.update`
- `receivables.aging`
- `rep.credit_holds`
- `runs.get`, `runs.list`
- `stock.by_location`, `stock.first_count_progress`, `stock.items`, `stock.moves`, `stock.on_hand`, `stock.openings`, `stock.post`, `stock.reorder`
- `stock_counts.area_options`, `stock_counts.cancel`, `stock_counts.get`, `stock_counts.lines`, `stock_counts.list`, `stock_counts.refresh_line`, `stock_counts.save_lines`, `stock_counts.start`
- `stock_lots.list`
- `supplier_payments.get`, `supplier_payments.list`
- `supplier_returns.cancel`, `supplier_returns.create`, `supplier_returns.credit_links`, `supplier_returns.get`, `supplier_returns.link_credit_note`, `supplier_returns.list`, `supplier_returns.post`, `supplier_returns.remaining`, `supplier_returns.update`
- `suppliers.create`, `suppliers.get`, `suppliers.list`, `suppliers.update`
- `transfers.get`, `transfers.list`
- `vat.summary`

## 3 - Other business workflows, including tasks, calculator and inbox triage

- `activities.cancel`, `activities.done`, `activities.for_record`, `activities.mine`, `activities.my_summary`, `activities.plan`, `activities.reschedule`
- `activity_types.list`, `activity_types.save`
- `ai_drafts.filing_propose`, `ai_drafts.get`, `ai_drafts.list`, `ai_drafts.partner_create`
- `ai_proposals.get`, `ai_proposals.list`
- `amendments.list`, `amendments.save`
- `attachements.file`, `attachements.get`, `attachements.list`, `attachements.save`
- `calc.abandon`, `calc.annex_map`, `calc.apply_rates`, `calc.ask_price`, `calc.attach`, `calc.attachments`, `calc.compare`, `calc.costs_set`, `calc.create`, `calc.detach_file`, `calc.detach_quote`, `calc.for_quote`, `calc.get`, `calc.home`, `calc.items`, `calc.list`, `calc.own_hints`, `calc.price_base`, `calc.price_base_use_line`, `calc.price_base_use_rate`, `calc.price_list_ensure`, `calc.price_list_rows`, `calc.price_list_select`, `calc.price_list_upsert_row`, `calc.price_list_use_line`, `calc.price_lists`, `calc.price_set`, `calc.purchase_prices`, `calc.quote_preview`, `calc.refresh_costs`, `calc.revise`, `calc.save`, `calc.stats`, `calc.to_quote`, `calc.unvalued_items`, `calc.update_quote`, `calc.versions`, `calc.whatif`, `calc.whatif_version`
- `calc_ai.drafts`, `calc_ai.old_prices`, `calc_ai.state`
- `calc_libraries.list`, `calc_libraries.rows`
- `calc_rates.amounts`, `calc_rates.list`, `calc_rates.save`
- `calc_settings.get`
- `calc_templates.list`
- `chantiers.aggregate`, `chantiers.assign_lot`, `chantiers.costs_by_lot`, `chantiers.create`, `chantiers.get`, `chantiers.list`, `chantiers.progress`, `chantiers.update`
- `checks.count`, `checks.page`
- `company_qualifications.list`, `company_qualifications.request_check`, `company_qualifications.save`
- `contract_guarantees.save`
- `contract_lines.list`
- `contract_term_sets.list`, `contract_term_sets.save`
- `contracts.create`, `contracts.create_from_tender`, `contracts.dossier`, `contracts.get`, `contracts.list`, `contracts.request_terms_check`, `contracts.set_status`, `contracts.update`, `contracts.update_terms`
- `crm_lost_reasons.list`, `crm_lost_reasons.save`
- `crm_stages.list`, `crm_stages.reorder`, `crm_stages.save`
- `crm_tags.list`, `crm_tags.save`
- `customers.get_mail`, `customers.set_mail`, `customers.set_salesperson`, `customers.set_visit`
- `decomptes.create`, `decomptes.get`, `decomptes.list`, `decomptes.propose`, `decomptes.request_check`, `decomptes.save`
- `delivery_zones.list`, `delivery_zones.save`
- `drive.record_documents`, `drive.retention`, `drive.usage`
- `drive_documents.aggregate`, `drive_documents.get`, `drive_documents.link`, `drive_documents.list`, `drive_documents.lock`, `drive_documents.move`, `drive_documents.rename`, `drive_documents.restore`, `drive_documents.set_details`, `drive_documents.set_tags`, `drive_documents.unlink`
- `drive_events.list`
- `drive_folders.archive`, `drive_folders.get`, `drive_folders.list`, `drive_folders.move`, `drive_folders.save`
- `drive_tags.list`, `drive_tags.save`, `drive_tags.save_category`
- `drive_versions.list`, `drive_versions.restore`
- `followers.follow`, `followers.list`, `followers.unfollow`
- `guarantees.get`, `guarantees.list`, `guarantees.request_check`, `guarantees.request_release`, `guarantees.save`
- `holdbacks.list`
- `inbox.bin`, `inbox.bin_list`, `inbox.counts`, `inbox.create_draft`, `inbox.reclassify`, `inbox.reject`, `inbox.restore`
- `ledger.account_lines`, `ledger.accounts`, `ledger.balance_sheet`, `ledger.bank_lines`, `ledger.bank_reconciliation`, `ledger.checks`, `ledger.close_checklist`, `ledger.cpc`, `ledger.entries`, `ledger.entry_get`, `ledger.journals`, `ledger.partner_checks`, `ledger.partner_ledger`, `ledger.periods`, `ledger.rules`, `ledger.settings`, `ledger.trial_balance`, `ledger.vat_deductions`, `ledger.vat_history`, `ledger.vat_return`, `ledger.vat_review`
- `marches_reco.alert_open`, `marches_reco.alert_save`, `marches_reco.alerts_list`, `marches_reco.capacity`, `marches_reco.digest`, `marches_reco.get`, `marches_reco.history_list`, `marches_reco.history_save`, `marches_reco.list`, `marches_reco.mark`, `marches_reco.paper_alerts`, `marches_reco.patterns`, `marches_reco.price_position`, `marches_reco.profile_get`, `marches_reco.profile_save`, `marches_reco.seen`, `marches_reco.similar`, `marches_reco.unmark`
- `members.pick`
- `notes.post`
- `notice_ai.get`, `notice_ai.report`
- `opportunities.aggregate`, `opportunities.archive`, `opportunities.calcs`, `opportunities.create`, `opportunities.create_calc`, `opportunities.create_quote`, `opportunities.get`, `opportunities.list`, `opportunities.mark_lost`, `opportunities.mark_won`, `opportunities.reopen`, `opportunities.set_stage`, `opportunities.update`
- `payment_clocks.save`
- `products.apply_calc_cost`, `products.cost_for_calc`
- `project_lots.list`, `project_lots.save`, `project_lots.seed_from_calc`, `project_lots.set_progress`
- `project_tags.list`, `project_tags.save`
- `projects.accept`, `projects.aggregate`, `projects.budget_from_calc`, `projects.calc_compare`, `projects.calc_margins`, `projects.cancel`, `projects.close`, `projects.cost_lines`, `projects.create`, `projects.get`, `projects.journal`, `projects.list`, `projects.reopen`, `projects.set_cost_kind`, `projects.set_health`, `projects.sheet`, `projects.update`
- `public_buyers.list`, `public_buyers.set`
- `public_payments.list`
- `purchase_orders.calc_plan`, `purchase_orders.create_from_calc`
- `receptions.list`, `receptions.save`
- `rep.customers`, `rep.orders`, `rep.quote_create`, `rep.quote_get`, `rep.quote_submit`, `rep.quote_update`, `rep.quotes`
- `runs.cancel`, `runs.close`, `runs.create`, `runs.create_from_calc`, `runs.open`, `runs.set_abnormal`, `runs.split`
- `service_orders.list`, `service_orders.save`
- `shopfloor.board`
- `site_requests.draft`, `site_requests.get`, `site_requests.list`, `site_requests.to_purchase_order`
- `steps.done`, `steps.record`
- `task_stages.list`, `task_stages.reorder`, `task_stages.save`
- `tasks.aggregate`, `tasks.archive`, `tasks.assign`, `tasks.calendar`, `tasks.create`, `tasks.get`, `tasks.list`, `tasks.set_stage`, `tasks.set_state`, `tasks.update`
- `tender_history.add_public`
- `tender_lines.cost_from_calc`, `tender_lines.list`, `tender_lines.price_from_calc`, `tender_lines.price_from_estimate`, `tender_lines.save`, `tender_lines.to_calc`
- `tender_lots.save`
- `tender_notices.get`, `tender_notices.list`, `tender_notices.match_link`, `tender_notices.status`
- `tender_requirements.apply_template`, `tender_requirements.attach`, `tender_requirements.list`, `tender_requirements.save`
- `tender_templates.list`, `tender_templates.save`
- `tenders.aggregate`, `tenders.bid_price_help`, `tenders.calendar`, `tenders.cancel`, `tenders.create`, `tenders.create_from_notice`, `tenders.get`, `tenders.list`, `tenders.mark_lost`, `tenders.mark_won`, `tenders.request_check`, `tenders.set_buyer`, `tenders.set_stage`, `tenders.update`
- `usages.add`, `usages.lots`, `usages.propose`, `usages.reverse`, `usages.to_confirm`
- `vault.expiring`

## 4 - Finance analysis, collection and follow-up preparation

The counts above describe the original snapshot. B3b also classifies the following reads from migrations 1537–1539 for authenticated human sessions only. The database AI restrictions on these reads, the cash forecast and the weekly brief still apply. A model request gets the link to the corresponding screen without figures. An approved follow-up draft stores only the text in the action preview.

- `money.cash_thirteen_weeks`, `money.instrument_exposure`, `money.receivable_check`, `money.receivables`

Original inventory

- `cash_forecast.get`
- `cash_recurring.archive`, `cash_recurring.create`, `cash_recurring.list`, `cash_recurring.update`
- `collection.pause`, `collection.prepare`, `collection.queue`, `collection.resume`, `collection.settings_get`
- `customers.late_status`
- `finance_alerts.count`, `finance_alerts.get`, `finance_alerts.list`, `finance_alerts.mute`, `finance_alerts.unmute`
- `finance_letters.generate_now`, `finance_letters.get`, `finance_letters.latest`, `finance_letters.list`
- `money.weekly`, `money.weekly_rows`

## P - Human only under PIN policy, including formerly gated operations

- `ai_drafts.accept_transfer`
- `amendments.approve`
- `attendance.day_correct`, `attendance.sheet_sign`
- `bank_accounts.add`, `bank_accounts.deactivate`, `bank_accounts.edit`, `bank_accounts.set_default`
- `bank_deposits.done`
- `bank_statements.accountant`, `bank_statements.confirm`, `bank_statements.undo`, `bank_statements.void`, `bank_statements.window`
- `bills.confirm`
- `cash.bank_balance_set`, `cash.count`, `cash.create_register`, `cash.move`, `cash.set_default_register`
- `checks.decide_company_legal`, `checks.decide_many`
- `company.enable_finance_agent`, `company.enable_text_chat`, `company.enable_voice_chat`, `company.owner_transfer_cancel`, `company.owner_transfer_confirm`, `company.owner_transfer_request`, `company.set_ai_connectors`, `company.set_ai_drafts`, `company.set_construction_pack`, `company.set_cost_basis`, `company.set_credit_warn_pct`, `company.set_customer_portal`, `company.set_invoice_number_format`, `company.set_invoice_start_number`, `company.set_invoicing_live`, `company.set_legal_details`, `company.switch_cost_basis`
- `contracts.holdback_release`
- `credit_notes.create`, `credit_notes.post`
- `customer_open_items.add`
- `customers.set_credit`, `customers.set_credit_hold`
- `decomptes.create_invoice`, `decomptes.record_approved`
- `deliveries.cancel`, `deliveries.post`
- `delivery_returns.post`
- `devices.revoke`
- `discount_limits.set`
- `drive.set_retention`
- `drive_documents.delete_permanently`
- `employees.set_wage`
- `enrolments.cancel`
- `expenses.cancel`, `expenses.confirm`, `expenses.reject`
- `fiscal.set_company`, `fiscal.set_customer`, `fiscal.set_supplier`
- `guarantees.mark_called`, `guarantees.mark_released`
- `invoices.post`
- `issued.link_bank_line`, `issued.unlink_bank_line`
- `leaves.void`
- `ledger.account_save`, `ledger.activate`, `ledger.activate_check`, `ledger.bill_line_account_set`, `ledger.document_option_set`, `ledger.item_nature_set`, `ledger.opening_vat_set`, `ledger.pause`, `ledger.period_lock`, `ledger.period_unlock`, `ledger.post_manual`, `ledger.resume`, `ledger.reverse`, `ledger.rule_save`, `ledger.settings_save`, `ledger.vat_declare`, `ledger.vat_withholding_cancel`, `ledger.vat_withholding_record`, `ledger.year_close`, `ledger.year_reopen`
- `payments.allocate`, `payments.confirm_proposal`, `payments.endorse`, `payments.record`, `payments.release_allocation`, `payments.return_endorsement`, `payments.set_status`
- `payroll.advance_give`, `payroll.occasional_confirm`, `payroll.occasional_payee_rib_set`, `payroll.occasional_reverse`, `payroll.rib_set`, `payroll.run_pay`, `payroll.run_post`, `payroll.run_reverse`, `payroll.transfer_batch_void`
- `people.create`, `people.create_shop`, `people.rename`, `people.reset_pin`, `people.set_active`, `people.set_face`, `people.set_role`, `people.unlock`, `people.unlock_now`, `people.unlock_password`
- `receipts.cancel`, `receipts.post`
- `recovery.set_channel`, `recovery.set_email`
- `roles.create`, `roles.rename`, `roles.set_active`, `roles.set_permissions`
- `site_requests.to_transfer`
- `site_stock.cancel_direct_receipt`, `site_stock.count`, `site_stock.use`
- `stock.count`, `stock.revalue`, `stock.reverse`, `stock.scrap`, `stock.transfer`, `stock.transfer_batch`
- `stock_counts.post`
- `supplier_open_items.add`
- `supplier_payments.allocate`, `supplier_payments.record`, `supplier_payments.release_allocation`, `supplier_payments.set_status`
- `tenders.mark_submitted`
- `vat.save_rate`

## H - Deletions and human decision, attestation, approval or rejection, including decisions on AI output

- `drive_documents.trash`
- `customer_prices.delete`, `price_list_rules.delete`, `company_qualifications.delete`, `marches_reco.alert_delete`, `marches_reco.history_delete`, `notes.delete`, `service_orders.delete`, `tender_lines.delete`, `tender_lots.delete`, `tender_requirements.delete`, `timesheets.delete_draft`

- `ai_drafts.accept`, `ai_drafts.reject`
- `ai_proposals.accept_reading`, `ai_proposals.reject`
- `attachements.accept`
- `attendance.sheet_reject`, `attendance.sheet_validate`
- `bank_statements.personal`
- `bills.reject`
- `calc_ai.accept_prices`, `calc_ai.decide`, `calc_ai.reject`
- `checks.decide`
- `finance_alerts.decide`
- `inbox.accept_external`, `inbox.confirm_not_hr`, `inbox.release_from_rh`
- `payments.protest`, `payments.reject_proposal`, `payments.settle_bounced`
- `site_requests.decide`
- `steps.decide`
- `tenders.decide_go`
- `timesheets.validate`
- `usages.confirm`, `usages.reject`
- `workers.accept`, `workers.reject`

## A - Human setup, administration, access control, legal choices and policy settings

- `bank_accounts.list`
- `calc_settings.save`
- `chantiers.set_members`
- `collection.settings_set`
- `company.ack_invoicing_notice`, `company.bid_price_help_status`, `company.cost_basis_switch_get`, `company.cost_basis_switch_lines`, `company.cost_basis_switch_preview`, `company.disable_finance_agent`, `company.disable_text_chat`, `company.disable_voice_chat`, `company.industry_get`, `company.legal_get`, `company.onboarding_get`, `company.owner_transfer_get`, `company.set_bid_price_help`, `company.set_cash_forecast`, `company.set_inbox_public`, `company.set_industry`, `company.set_install_app`, `company.set_late_bill_days`, `company.set_lock_confirmed_orders`, `company.set_onboarding`, `company.set_payroll_enabled`, `company.set_voice`
- `discount_limits.list`
- `drive_folders.roles`, `drive_folders.set_access`
- `finance_agent.settings_save`
- `followers.add`, `followers.remove`
- `inbox_links.create`, `inbox_links.list`, `inbox_links.revoke`, `inbox_links.rotate`
- `mail.prefs_set`, `mail.settings_set`
- `money.set_weekly_email`
- `plan.legacy`
- `rep_scopes.list`, `rep_scopes.set`
- `roles.assignable`, `roles.list`
- `terms.overview`, `terms.pending`, `terms.text`

## S - Private identity, HR, payroll, biometric, credential or access-link data kept off model inputs

- `account.get`
- `ai_connections.list`, `ai_connections.mine`, `ai_connections.revoke_mine`
- `ai_connectors.settings`
- `ai_tool_calls.list`
- `attendance.list`, `attendance.month`, `attendance.my_sites`, `attendance.sheet_get`, `attendance.sheet_save`
- `timesheets.aggregate`, `timesheets.list`, `timesheets.log`, `timesheets.update`
- `workers.list`, `workers.proposals`, `workers.propose`
- `attendance.without_cnss`
- `devices.list`
- `employees.faces`, `employees.list`, `employees.missing_photo`, `employees.save`
- `enrolments.list`
- `inbox_public.status`
- `notices.mine`, `notices.owner_admins`, `notices.owner_not_activated`, `notices.read`
- `payroll.advance_get`, `payroll.advances_list`, `payroll.cnss_month`, `payroll.dts_communes`, `payroll.dts_declarant`, `payroll.dts_declarant_set`, `payroll.dts_identities`, `payroll.dts_identity_set`, `payroll.dts_year`, `payroll.employee_profile`, `payroll.ir_remittance_add`, `payroll.ir_remittance_cancel`, `payroll.ir_remittances`, `payroll.occasional_create`, `payroll.occasional_discard`, `payroll.occasional_get`, `payroll.occasional_list`, `payroll.occasional_payee_save`, `payroll.occasional_payees_list`, `payroll.occasional_rate`, `payroll.occasional_year`, `payroll.opening_ytd_list`, `payroll.opening_ytd_none`, `payroll.opening_ytd_none_all`, `payroll.opening_ytd_set`, `payroll.pay_facts_set`, `payroll.pay_terms_set`, `payroll.payment_sources`, `payroll.payslip_print`, `payroll.payslips_list`, `payroll.rubrics_list`, `payroll.run_cancel`, `payroll.run_check`, `payroll.run_compute`, `payroll.run_fill`, `payroll.run_get`, `payroll.run_open`, `payroll.run_payments_list`, `payroll.runs_list`, `payroll.settings_list`, `payroll.settings_set`, `payroll.transfer_batches_list`
- `people.list`
- `recovery.get`
- `workers.delete_id_number`, `workers.identity_check`, `workers.save`

## E - External sharing, delivery evidence, file transfer, export or bulk import requires the dedicated UI

- `money.record_contact` (added after the snapshot, requires an actual contact)

- `attendance.export`
- `collection.log_share`
- `drive_documents.create`, `drive_documents.new_version`
- `finance_letters.mark_shared`
- `imports.cancel`, `imports.get`, `imports.list`, `imports.rows`, `imports.set_mapping`, `imports.targets`
- `inbox.upload`
- `ledger.vat_deductions_csv`
- `marches_reco.history_import`
- `partners.index`
- `portal.contacts_invite`, `portal.contacts_list`, `portal.contacts_revoke`, `portal.events_list`, `portal.share_document`, `portal.shared_documents_list`, `portal.unshare_document`
- `tender_lines.import`

## X - Application plumbing, account state, diagnostics and usage outside the business tool surface

- `ai.budget`, `ai.usage_summary`
- `checks.bulk_ids`
- `finance_agent.status`
- `inbox.retry`
- `install_app.status`
- `mail.outbox_list`, `mail.prefs_get`, `mail.settings_get`
- `me.company`, `me.permissions`
- `money.weekly_email`
- `onboarding.hide`, `onboarding.set_later`, `onboarding.status`, `onboarding.welcome_once`
- `plan.invoice_print`, `plan.status`, `plan.summary`
- `text_chat.status`
- `voice.set_language`, `voice.status`
- `voice_chat.status`

## I - Internal registry only, reserved for server routes

- `ai.finish`, `ai.tender_go_begin`, `ai.tender_read_begin`
- `calc_ai.begin`, `calc_ai.finish`
- `collection._manual_email_claim`, `collection._manual_email_finish`
- `company.owner_transfer_mail_to`
- `connectors.approve`, `connectors.deny`, `connectors.produced_items`, `connectors.request_get`
- `documents.bank_deposit_pdf`, `documents.legal`, `documents.legal_purchase`, `documents.tender_bordereau`
- `enrolments.create`
- `files.drive_key`, `files.face_key`, `files.face_placeholder`, `files.get`, `files.inbox_key`, `files.open_check_photo`, `files.open_drive`, `files.open_face`, `files.open_inbox`, `files.register`, `files.register_drive`, `files.register_face`, `files.register_inbox`, `files.register_rendered`
- `imports.cells`, `imports.chunk_begin`, `imports.chunk_save`, `imports.expire_unrun`, `imports.finish`, `imports.head`, `imports.item_matches`, `imports.precheck`, `imports.ref_claim`, `imports.refs_find`, `imports.refused_cells`, `imports.restage`, `imports.stage`, `imports.stage_rows`
- `payroll._transfer_batch_record`, `payroll._transfer_data`, `payroll.cnss_bds_record`, `payroll.cnss_preetabli_import`, `payroll.dts_file`
- `people.issue_credentials`
- `sales._send_claim`, `sales._send_finish`, `sales._send_prepare`
- `terms.accept`
- `text_chat.begin`, `text_chat.finish`
- `voice.name_begin`, `voice.name_finish`, `voice.name_lookup`
- `voice_chat.begin`, `voice_chat.finish`
