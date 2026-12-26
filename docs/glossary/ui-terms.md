# Interface glossary: one name per thing

Used by every screen text in `web/src/i18n`. `web/src/i18n/__tests__/glossary.test.ts` fails when a banned word comes back.

| Thing | French | Arabic | Not used |
|---|---|---|---|
| Order from a customer | Commande client | طلبية زبون | Bon de commande |
| Order to a supplier | Commande fournisseur | طلبية مورّد | Bon de commande, سند الطلب |
| Amount before VAT | Total HT | المجموع دون ضريبة | Montant HT, Montant hors taxes, Sous-total, المجموع الفرعي |
| Amount with VAT | Total TTC | المجموع مع الضريبة | شامل الضريبة |
| What remains to be paid | Montant dû | المبلغ المستحق | Reste à payer, Reste à encaisser, Reste dû, Restant dû, الباقي المستحق |
| What is sold or stocked | Produit | منتج | Article, صنف |
| Text of a line | Désignation | البيان | Libellé (of a document line) |
| Missing required field | Ce champ est obligatoire. | هذا الحقل إلزامي. | Obligatoire. |
| VAT | TVA | TVA | ض.ق.م, القيمة المضافة |
| Posted | Comptabilisé | مقيّدة | مقيّدة محاسبياً |
| Paid | Payé | مؤداة / مؤدى (agreement) | |
| Save | Enregistrer | حفظ | تسجيل on a save button |
| Cancel | Annuler | إلغاء | تجاهل |
| Goods receipts | Réceptions | وصولات الاستلام | الاستلامات |
| Price lists | Tarifs / listes de prix | لوائح الأثمان | لوائح الأسعار |

Exceptions, kept on purpose:

- Printed document names stay "Bon de commande" / "سند الطلب" (print buttons, PDF preview, the e-mail that sends the PDF).
- `marches:procedure.bon_de_commande` is the public-procurement procedure of that name.
- "article 193", "art. 92" and the like are articles of the tax code, not products.
- Administration screens (`admin.json`) are not covered.
- Construction materials ("Matières", المواد) are a family of costs, not a synonym of Produit.
