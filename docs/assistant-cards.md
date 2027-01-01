# The assistant's cards: margins, future cash, VAT

Ask « Quelle est la marge de Villa Anfa ? », « Ma trésorerie à venir ? » or « TVA à déclarer » in the written assistant: the answer opens a card with the exact figures and a link to the full page.

## The rule: the AI picks the question, never sees the figure

These figures can hold wages, so the database refuses them to every AI session (`app._payroll_ai_channel`). The cards keep that wall:

1. The model calls `afficher_marge`, `afficher_tresorerie_a_venir` or `afficher_tva` (`api/src/text-chat/cards.ts`). The server reads nothing; it tells the model « shown » and puts the card's name in the answer.
2. The browser reads the figures itself (`money.margins`, `money.cash_thirteen_weeks`, `money.tax_social`) with the person's own session and rights, and draws them (`web/src/assistant/MoneyCard.tsx`).
3. The next question carries the texts of the conversation only, never a card's figures.

So the model cannot explain or compare these figures, and says so when asked.

| Risk | Answer | Test |
|---|---|---|
| A figure of a card reaches the AI | it never passes through the chat's route, its answer or its history | `api/test/text-chat-cards.test.ts`, `web/e2e/real-api/assistant-cards.spec.ts` |
| Somebody sees a figure their pages refuse | same reads as the pages, same rights; else one sentence, no figure | `web/src/assistant/__tests__/money-card.test.tsx` |
| The model makes up a figure | the prompt forbids it: only a real model can prove it holds | not proven, see below |
| Construction pack off | no chantier or marché card | `api/test/text-chat-cards.test.ts` |
| An older browser tab | cards are sent only to a browser that asks (`cards: true`) | same |

## Limits

- Tried with a scripted model only (no key of the real one on the test machine). Before relying on it: ask the real assistant about ten questions, in French, Arabic and darija.
- No margin of the whole company for a month: only a chantier, a marché or a product, since the beginning.
- VAT: the period to declare. Other months: Comptabilité > Rapport de taxes.
- Written assistant only, not the voice.
- Reports (« un rapport des ventes par client ») are a fourth card: docs/sentence-reports.md.
- Needs Mosaid Finance on for the company; future cash also needs the cash forecast switched on.
