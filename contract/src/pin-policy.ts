// PIN reduction (2026-12-04, reviews/pin-final-2026-12-04.md): the names of every op that asked a PIN before the
// reduction, frozen. A connector, voice or any AI tool never runs one of these, whatever its PIN mode today (a DROP
// never opens an op to a connector by accident). Never remove a name; a new PIN op does not need to be added (its
// stepUp / pinGate already refuses it), but may be.
// 142 names of the review (section 2) + ai_drafts.accept_transfer (added on main after the review, 1310; KEEP)
// + payments.endorse (1485, AMOUNT: a received paper handed to a supplier is a supplier payment)
// + stock.post (1594, AMOUNT: a write-off above 5 000 DH at cost; it never asked a PIN before, added so no connector,
// voice or AI tool ever maps it).
export const PIN_OPS_FROZEN: ReadonlySet<string> = new Set([
  'cash.create_register', 'cash.set_default_register', 'cash.move', 'cash.count', 'cash.bank_balance_set',
  'attendance.sheet_sign', 'attendance.day_correct', 'devices.revoke', 'enrolments.cancel',
  'bank_accounts.add', 'bank_accounts.edit', 'bank_accounts.deactivate', 'bank_accounts.set_default',
  'bank_statements.confirm', 'bank_statements.undo', 'bank_statements.void', 'bank_statements.accountant', 'bank_statements.window',
  'checks.decide_many', 'company.set_ai_connectors', 'company.set_ai_drafts', 'amendments.approve',
  'decomptes.record_approved', 'decomptes.create_invoice', 'contracts.holdback_release',
  'company.set_cost_basis', 'company.switch_cost_basis', 'company.set_invoicing_live', 'company.set_invoice_number_format',
  'company.set_invoice_start_number', 'company.set_legal_details', 'company.set_customer_portal',
  'customers.set_credit', 'company.set_credit_warn_pct', 'customers.set_credit_hold',
  'drive_documents.delete_permanently', 'drive.set_retention', 'company.enable_finance_agent',
  'deliveries.post', 'deliveries.cancel', 'leaves.void', 'issued.link_bank_line', 'issued.unlink_bank_line',
  'ledger.account_save', 'ledger.rule_save', 'ledger.settings_save', 'ledger.item_nature_set', 'ledger.bill_line_account_set',
  'ledger.document_option_set', 'ledger.vat_withholding_record', 'ledger.vat_withholding_cancel', 'ledger.post_manual',
  'ledger.reverse', 'ledger.period_lock', 'ledger.period_unlock', 'ledger.year_close', 'ledger.year_reopen',
  'ledger.activate_check', 'ledger.activate', 'ledger.pause', 'ledger.resume', 'ledger.vat_declare', 'ledger.opening_vat_set',
  'fiscal.set_company', 'fiscal.set_customer', 'fiscal.set_supplier',
  'payments.record', 'supplier_payments.record', 'credit_notes.create', 'bills.confirm', 'credit_notes.post',
  'payments.set_status', 'supplier_payments.set_status', 'payments.allocate', 'supplier_payments.allocate',
  'payments.release_allocation', 'supplier_payments.release_allocation',
  'expenses.confirm', 'expenses.reject', 'expenses.cancel', 'company.set_construction_pack', 'checks.decide_company_legal',
  'payroll.occasional_payee_rib_set', 'payroll.occasional_confirm', 'payroll.occasional_reverse', 'payroll.rib_set',
  'payroll.run_post', 'payroll.run_reverse', 'payroll.advance_give', 'payroll.run_pay', 'payroll.run_payment_cancel', 'payroll.transfer_batch_void',
  'people.create', 'people.create_shop', 'people.set_active', 'people.set_role', 'people.reset_pin', 'people.unlock',
  'people.unlock_now', 'people.unlock_password', 'recovery.set_channel', 'recovery.set_email', 'people.rename', 'people.set_face',
  'company.owner_transfer_request', 'company.owner_transfer_confirm', 'company.owner_transfer_cancel',
  'roles.create', 'roles.rename', 'roles.set_permissions', 'roles.set_active', 'employees.set_wage',
  'bank_deposits.done', 'receipts.post', 'receipts.cancel', 'delivery_returns.post', 'vat.save_rate', 'invoices.post',
  'site_requests.to_transfer', 'site_stock.use', 'site_stock.count', 'site_stock.cancel_direct_receipt',
  'stock_counts.post', 'stock.transfer', 'stock.transfer_batch', 'stock.scrap', 'stock.revalue', 'stock.reverse', 'stock.count',
  'tenders.mark_submitted', 'guarantees.mark_released', 'guarantees.mark_called',
  'company.enable_text_chat', 'company.enable_voice_chat', 'discount_limits.set',
  'enrolments.create', 'people.issue_credentials', 'connectors.approve', 'payroll._transfer_data', 'payroll._transfer_batch_record',
  'customer_open_items.add', 'supplier_open_items.add', 'payments.confirm_proposal',
  'ai_drafts.accept_transfer',
  // 1485: endorsing a received cheque / LCN to a supplier pays that supplier (AMOUNT, the supplier-payment line, 10 000 DH).
  'payments.endorse',
  // 1485: giving an endorsement back reverses that supplier payment: same gate as endorsing (AMOUNT, supplier-payment line).
  'payments.return_endorsement',
  // 1594 (Ali 2026-12-21): a stock write-off (negative adjustment) above 5 000 DH at cost (AMOUNT, the stock count line).
  'stock.post',
  // 1601: money given back to a customer, and its cancellation (AMOUNT, 5 000 DH). No connector, voice or AI tool, ever.
  'customer_refunds.record', 'customer_refunds.cancel',
]);
