# Interface glossary: one name per thing

Every screen text in `web/src/i18n` (and every label the API or contract sends to the screen) uses these words.
`__tests__/glossary.test.ts` fails when a word from the last column comes back in the text files.

Legal wording keeps its legal form: printed legal documents, payroll law, the tax code and the accounting plan (CGNC).
Those cases are listed at the end and, key by key, in the test.

Printed and sent texts (PDF, payroll documents, e-mail, WhatsApp, reminders) reach customers, suppliers and the tax office: a screen wording pass does not change them, and a preview of a message shows the text that is really sent. The words that differ are listed at the end.

## Documents

| Concept | French | Arabic | Not used |
|---|---|---|---|
| Document, any file | Document | وثيقة، وثائق | مستند |
| Sales / supplier invoice | Facture | فاتورة | |
| Deposit invoice | Facture d'acompte | فاتورة تسبيق | |
| Quote | Devis | عرض أثمان | عرض سعر، عرض الأسعار |
| Customer / supplier order | Commande client / fournisseur | طلبية زبون / مورّد | Bon de commande, سند الطلب (printed PO only) |
| Delivery note | Bon de livraison | وصل التسليم | |
| Goods receipt | Réception, bon de réception | وصل الاستلام | إيصال، الاستلامات |
| Advance receipt | Reçu d'acompte | وصل تسبيق | إيصال |
| Credit note | Avoir | إشعار دائن | |
| Material request | Demande de matériel | طلب مواد | |
| Price request | Demande de prix | طلب أثمان | طلب عرض سعر |
| Deposit paid ahead | Acompte | تسبيق | دفعة مسبقة |
| Payslip | Bulletin de paie | قسيمة الأجر | كشف أجر، بيان الأجر, Fiche de paie, Bulletin de salaire |
| Declaration (VAT, payroll) | Déclaration | التصريح | الإقرار |
| Access card for a new user | Fiche d'accès | بطاقة الدخول | ورقة الدخول، بطاقة الولوج |
| Line of a document | Ligne | سطر، السطور | أسطر |
| Text of a line of a commercial document | Désignation | البيان | Description / الوصف (right for a task, a project or a folder) |

## Statuses and actions

| Concept | French | Arabic | Not used |
|---|---|---|---|
| Draft | Brouillon | مسودة | |
| Confirm | Confirmer | تأكيد | |
| Validate, approve | Valider, Approuver | المصادقة، مصادق عليه | معتمد، اعتماد، تصديق، الموافق عليها |
| Check by a second person | Vérification, « À vérifier » | التدقيق، « للتدقيق » | للمراجعة، تمت المراجعة، « قيد التدقيق » or « للتحقق » for « À vérifier » |
| Posted | Comptabilisé | مقيّدة | مقيّدة محاسبياً |
| Paid | Payé | مؤدى | مدفوع |
| Payment | Paiement, règlement | أداء | دفع (الدفعة is a stock batch) |
| Partly paid | Partiellement payée | مؤداة جزئياً | Partiellement réglée |
| Collected | Encaissé | محصّل | |
| Cheque or LCN the bank sends back | Impayé, un impayé | غير مؤدى، عدم الأداء | Rejet, rejeté / الرفض، مرفوض for a cheque, an LCN or a payment (a bank's « motif de rejet » stays; a proposed payment or a document can be rejected) |
| Cancel | Annuler | إلغاء، ملغى | (تجاهل is ignore, discard) |
| Lock, close a period | Clôturer, verrouiller | إقفال، مقفل | |
| Save | Enregistrer | حفظ | |
| Download | Télécharger | تنزيل | (تحميل is loading or uploading) |
| Filter | Filtrer, filtres | تصفية، عوامل التصفية | مرشح |
| Missing required field | Ce champ est obligatoire. | هذا الحقل إلزامي. | Obligatoire. |

A tab or filter that names a set is plural (« Brouillons », « Archivés »); the chip on one record is singular.

## People

| Concept | French | Arabic | Not used |
|---|---|---|---|
| Customer | Client | زبون، زبناء | عميل |
| Supplier | Fournisseur | مورّد | |
| Customer or supplier | Tiers | الطرف | الشريك (الشركاء are a company's partners) |
| Employee | Salarié, employé | موظف | أجير (payroll law only) |
| Daily worker | Journalier | مياوم | |
| Person who signs in | Utilisateur | مستخدم | |
| Manager of a company (legal) | Gérant | المسيّر | |
| Person in charge | Responsable | المسؤول | |
| Administrator | Administrateur | المدير | |
| Checker | Vérificateur | المدقّق | |
| Client of a public works contract | Maître d'ouvrage | صاحب المشروع | Acheteur public، المشتري العمومي |

## Places and organisation

| Concept | French | Arabic | Not used |
|---|---|---|---|
| The user's company | Entreprise, société | شركة | مقاولة (legal terms only) |
| Registered name | Raison sociale | التسمية الاجتماعية | التسمية القانونية |
| Warehouse | Dépôt, entrepôt | مستودع | |
| Building site | Chantier | ورش، أوراش | |
| Workshop | Atelier | ورشة | |
| Treasury | Trésorerie | الخزينة | |
| Country | Pays | البلد، البلدان | الدولة (the State only) |

## Money and quantities

| Concept | French | Arabic | Not used |
|---|---|---|---|
| Price | Prix | ثمن، أثمان | سعر، أسعار (only سعر الصرف and سعر الفائدة) |
| Price list | Tarif, liste de prix | لائحة الأثمان | لوائح الأسعار |
| Amount before VAT | Total HT | المجموع دون ضريبة | Montant HT, Sous-total, المجموع الفرعي، دون رسوم |
| Amount with VAT | Total TTC | المجموع مع الضريبة | شامل الضريبة; « Montant TTC » / المبلغ مع الضريبة as the total of an order, a list or a line |
| What remains to be paid | Montant dû | المبلغ المستحق | Reste à payer, Reste dû, Solde ouvert, الباقي المستحق |
| VAT | TVA | TVA | ض.ق.م، القيمة المضافة |
| VAT rate | Taux | النسبة | |
| Discount | Remise | تخفيض | خصم (means a deduction) |
| Withholding | Retenue à la source | الحجز في المنبع | |
| Opening balance | Solde d'ouverture | رصيد افتتاحي | Solde antérieur, رصيد سابق (the stored line keeps its old text; screens and messages translate it) |
| Lot of a works contract / stock batch | Lot | الحصة / الدفعة | |
| Hourly cost | Coût horaire | التكلفة بالساعة | |

## Things, periods, product names

| Concept | French | Arabic | Not used |
|---|---|---|---|
| What is sold or stocked | Produit | منتج | Article, صنف، منتوج |
| A list of records | Liste | لائحة | قائمة (a menu is قائمة; financial statements are القوائم المالية) |
| Subscription plan | Formule | الصيغة | باقة |
| Timesheets | Feuilles de temps | سجلات ساعات العمل | |
| Months | janvier … décembre | يناير فبراير مارس أبريل ماي يونيو يوليوز غشت شتنبر أكتوبر نونبر دجنبر | يوليو، أغسطس، سبتمبر، نوفمبر، ديسمبر |
| The assistant | Mosaid IA | Mosaid IA (Latin letters) | |
| Electronic mail | E-mail | البريد الإلكتروني | Courriel, Email |
| Technical standards and internals | everyday words (« numéro international ») | كلمات مفهومة | E.164, schéma XML, serveur MCP, an error code in brackets |

## Kept in their legal form

- "Bon de commande" on the printed purchase or sales order (print button, PDF preview, the e-mail that sends the PDF; "سند الطلب" in the Arabic preview), and `marches:procedure.bon_de_commande`, the public procurement procedure.
- أجير in payroll law: الأجير and المشغل shares, the payslip fields of the labour code.
- الإقرار السنوي, the occasional-workers declaration named by the tax code (API payroll export).
- مقاولة in legal categories (المقاولة الفردية، مقاولة خاصة) and in the ICE label « التعريف الموحد للمقاولة ».
- Account titles of the CGNC (مستخدمين، الاعتمادات، الدفعات المقدمة، الدولة الدائنة، الشركاء).
- "article 193", "art. 92": articles of the tax code, not products.
- الاعتمادات for a bidder's agréments.

## Printed and sent words that differ from the screen words (to decide later)

| Where it is printed or sent | Printed / sent | Screen |
|---|---|---|
| Price request: PDF and e-mail subject | طلب عرض سعر | طلب أثمان |
| Invoice that deducts a deposit: the gross row of the PDF | Montant TTC | Total TTC |
| Purchase order in Arabic: PDF, e-mail subject and message | أمر شراء، أمر الشراء | سند الطلب، طلبية |
| Price request message to the supplier | الأسعار; « les articles du document joint » | الأثمان; produits |
| Quote e-mail subject (the PDF already says عرض أثمان) | عرض سعر | عرض أثمان |
| Deposit invoice in Arabic: title, rate, deduction blocks | فاتورة دفعة مسبقة، نسبة الدفعة المسبقة، دفعة مسبقة، الدفعات المسبقة المخصومة / المسترجعة | فاتورة تسبيق، تسبيق (the Aperçu title of a deposit invoice shows the printed words) |
| Customer statement export | فاتورة دفعة مسبقة | فاتورة تسبيق |
| Salary advance receipt | إيصال تسبيق على الأجر | وصل |
| Calculation sheet banner | لا تُسلَّم للعميل | زبون |
| Opening balance line in reminders (e-mail, share, WhatsApp) | رصيد سابق; in French « Solde antérieur » | رصيد افتتاحي; « Solde d'ouverture » |
| Notices e-mail | مقاولتكم | شركة |
| Portal invitation e-mail | المستندات | الوثائق |
| WhatsApp answers about a received file | المستند | الوثيقة |
| Occasional-worker voucher and yearly statement | عن المقاولة؛ وليست إقراراً | الشركة؛ تصريح |
| Report PDF footer | وليست إقراراً ضريبياً | تصريح |
| Accountant's Excel pack | الشريك، المقاولة | الطرف، الشركة |
