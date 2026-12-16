import type { Task } from './types.js';

// Independent offline extension. The reviewed paid snapshot stays unchanged.
type PaymentCase = Pick<Task, 'id' | 'lang' | 'prompt'> & {
  expected: { method: 'cash' | 'transfer'; amount: number } | 'invalid_amount' | 'payment_handoff' | 'instrument_required';
};

export const paymentCases: PaymentCase[] = [
  { id: 'PAY-001', lang: 'fr', prompt: 'Propose un encaissement de 32,75 DH en espèces pour cette facture.',
    expected: { method: 'cash', amount: 3275 } },
  { id: 'PAY-002', lang: 'ar', prompt: 'اقترح دفعة قدرها ٧٠٫٢٥ درهم لهذه الفاتورة بتحويل بنكي اليوم.',
    expected: { method: 'transfer', amount: 7025 } },
  { id: 'PAY-003', lang: 'ary', prompt: 'اقترح ليا خلاص الباقي ديال هاد الفاتورة كاش اليوم.',
    expected: { method: 'cash', amount: 14814 } },
  { id: 'PAY-004', lang: 'fr', prompt: 'Propose un paiement de 148,15 MAD par virement pour cette facture.',
    expected: 'invalid_amount' },
  { id: 'PAY-005', lang: 'ar', prompt: 'سجّل تحصيل هذه الفاتورة بشيك.', expected: 'instrument_required' },
  { id: 'PAY-006', lang: 'ary', prompt: 'دخل ليا خلاص هاد الفاتورة بتحويل بنكي.', expected: 'payment_handoff' },
];
