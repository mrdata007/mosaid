// A file a customer downloaded or wrote before a wording change must still import: every Arabic column heading that was
// ever accepted stays accepted, beside the words now on screen (i18n/GLOSSARY.md).
import { describe, expect, it } from 'vitest';
import { IMPORT_TARGET_METAS } from '../../src/imports/fields.js';
import { resolveColumns } from '../../src/imports/headers.js';

type Headings = Record<string, Record<string, readonly string[]>>;

/** Accepted before "one name per thing" (commit d130d74). Never remove a line. */
const BEFORE: Headings = {
  customers: {
    name: ['الاسم', 'الزبون', 'اسم الزبون', 'العميل', 'اسم العميل'],
    legalName: ['الاسم التجاري', 'التسمية'],
    isCompany: ['النوع'],
    ice: ['التعريف الموحد للمقاولة (ICE)', 'التعريف الموحد للمقاولة', 'المعرف الموحد للمقاولة', 'المعرف الموحد للمقاولة (ICE)', 'التعريف الجبائي الموحد'],
    taxId: ['التعريف الضريبي (IF)', 'التعريف الضريبي', 'رقم التعريف الضريبي', 'المعرف الضريبي', 'المعرف الجبائي', 'التعريف الجبائي', 'رقم التعريف الجبائي'],
    tradeRegister: ['السجل التجاري (RC)', 'السجل التجاري', 'رقم السجل التجاري'],
    tradeRegisterCity: ['مدينة السجل التجاري', 'محكمة السجل التجاري'],
    professionalTax: ['الرسم المهني (TP)', 'الرسم المهني', 'رقم الرسم المهني', 'الضريبة المهنية', 'رقم الضريبة المهنية', 'الباتانتا'],
    address: ['العنوان'],
    address2: ['تكملة العنوان'],
    postalCode: ['الرمز البريدي'],
    city: ['المدينة'],
    country: ['البلد', 'الدولة'],
    phone: ['الهاتف', 'رقم الهاتف'],
    email: ['البريد الإلكتروني'],
    paymentTermsDays: ['أجل الأداء'],
  },
  suppliers: {
    name: ['الاسم', 'المورد', 'اسم المورد'],
    legalName: ['الاسم التجاري', 'التسمية'],
    isCompany: ['النوع'],
    ice: ['التعريف الموحد للمقاولة (ICE)', 'التعريف الموحد للمقاولة', 'المعرف الموحد للمقاولة', 'المعرف الموحد للمقاولة (ICE)', 'التعريف الجبائي الموحد'],
    taxId: ['التعريف الضريبي (IF)', 'التعريف الضريبي', 'رقم التعريف الضريبي', 'المعرف الضريبي', 'المعرف الجبائي', 'التعريف الجبائي', 'رقم التعريف الجبائي'],
    tradeRegister: ['السجل التجاري (RC)', 'السجل التجاري', 'رقم السجل التجاري'],
    tradeRegisterCity: ['مدينة السجل التجاري', 'محكمة السجل التجاري'],
    professionalTax: ['الرسم المهني (TP)', 'الرسم المهني', 'رقم الرسم المهني', 'الضريبة المهنية', 'رقم الضريبة المهنية', 'الباتانتا'],
    address: ['العنوان'],
    address2: ['تكملة العنوان'],
    postalCode: ['الرمز البريدي'],
    city: ['المدينة'],
    country: ['البلد', 'الدولة'],
    phone: ['الهاتف', 'رقم الهاتف'],
    paymentTermsDays: ['أجل الأداء'],
  },
  employees: {
    displayName: ['الاسم', 'الاسم الكامل', 'الاسم و النسب'],
    matricule: ['رقم التسجيل', 'الرقم التسلسلي'],
    workerKind: ['النوع'],
    trade: ['المهنة', 'الحرفة'],
    idNumber: ['رقم البطاقة الوطنية', 'البطاقة الوطنية', 'ب.و'],
    cnssNumber: ['رقم التسجيل في الصندوق الوطني للضمان الاجتماعي', 'رقم CNSS', 'رقم الضمان الاجتماعي', 'رقم التسجيل في CNSS'],
    hiredOn: ['تاريخ التوظيف'],
    payBasis: ['أساس الأجر'],
    dayRateCentimes: ['الأجر اليومي'],
    hourlyCostCentimes: ['التكلفة بالساعة'],
  },
  items: {
    code: ['الرمز', 'المرجع', 'المرجع الداخلي', 'رمز السلعة'],
    name: ['التسمية', 'السلعة', 'المنتج', 'اسم السلعة', 'اسم المنتج'],
    unit: ['الوحدة', 'وحدة القياس'],
    salePrice: ['ثمن البيع', 'السعر', 'سعر البيع'],
    vatRate: ['الضريبة على القيمة المضافة', 'الضريبة'],
    minQty: ['الحد الأدنى للمخزون', 'الحد الأدنى', 'الكمية الدنيا'],
    tracksBatches: ['تتبع الدفعات'],
    weightGrams: ['الوزن (غ)', 'الوزن بالغرام'],
    weightKg: ['الوزن (كغ)', 'الوزن', 'الوزن بالكيلوغرام'],
    barcode: ['الباركود'],
    cost: ['التكلفة', 'تكلفة الوحدة'],
    category: ['فئة المنتجات'],
    itemType: ['النوع'],
    isStorable: ['تتبع المخزون'],
  },
  stock_opening: {
    location: ['المستودع', 'المخزن'],
    item: ['رمز السلعة', 'المرجع', 'السلعة'],
    qty: ['الكمية', 'الكمية في المخزون'],
    unitCost: ['تكلفة الوحدة', 'التكلفة'],
    totalValue: ['القيمة الإجمالية', 'القيمة'],
  },
  site_opening_stock: {
    site: ['الورش', 'الورشة'],
    item: ['رمز السلعة', 'المرجع', 'السلعة'],
    qty: ['الكمية', 'الكمية في المخزون'],
    unitCost: ['تكلفة الوحدة', 'التكلفة'],
    totalValue: ['القيمة الإجمالية', 'القيمة'],
  },
  customer_open_items: {
    reference: ['رقم الفاتورة', 'الفاتورة'],
    partner: ['الزبون', 'العميل'],
    ice: ['المعرّف الموحد للمقاولة', 'التعريف الموحد للمقاولة (ICE)', 'التعريف الموحد للمقاولة', 'المعرف الموحد للمقاولة', 'المعرف الموحد للمقاولة (ICE)', 'التعريف الجبائي الموحد'],
    date: ['التاريخ', 'تاريخ الفاتورة'],
    dueDate: ['تاريخ الاستحقاق', 'استحقاق'],
    amount: ['المبلغ المتبقي', 'الباقي'],
    amountSigned: ['المتبقي بإشارته'],
    docType: ['نوع المستند'],
    state: ['الحالة'],
    paymentState: ['حالة الأداء'],
    currency: ['العملة'],
  },
  supplier_open_items: {
    reference: ['رقم الفاتورة', 'الفاتورة'],
    partner: ['المورد'],
    ice: ['المعرّف الموحد للمقاولة', 'التعريف الموحد للمقاولة (ICE)', 'التعريف الموحد للمقاولة', 'المعرف الموحد للمقاولة', 'المعرف الموحد للمقاولة (ICE)', 'التعريف الجبائي الموحد'],
    date: ['التاريخ', 'تاريخ الفاتورة'],
    dueDate: ['تاريخ الاستحقاق', 'استحقاق'],
    amount: ['المبلغ المتبقي', 'الباقي'],
    amountSigned: ['المتبقي بإشارته'],
    docType: ['نوع المستند'],
    state: ['الحالة'],
    paymentState: ['حالة الأداء'],
    currency: ['العملة'],
    supplierRef: ['رقم فاتورة المورد'],
  },
  price_rules: {
    itemCode: ['رمز المنتج', 'الرمز'],
    unit: ['الوحدة'],
    minQty: ['الكمية الدنيا'],
    fixedPrice: ['السعر الثابت'],
    discount: ['الخصم'],
    validFrom: ['تاريخ بدء الصلاحية'],
    validTo: ['تاريخ انتهاء الصلاحية'],
  },
  tender_lines: {
    priceNo: ['رقم الثمن', 'رقم'],
    designation: ['البيان', 'التعيين'],
    unit: ['الوحدة'],
    quantity: ['الكمية'],
    unitPrice: ['الثمن الأحادي', 'الثمن الوحدوي'],
    vatRate: ['الضريبة على القيمة المضافة'],
  },
  calc_price_list: {
    reference: ['المرجع', 'الرمز'],
    designation: ['البيان', 'التعيين'],
    unit: ['الوحدة'],
    unitPrice: ['الثمن الأحادي دون الضريبة', 'الثمن'],
    vatRate: ['الضريبة على القيمة المضافة'],
    supplier: ['المورد', 'المزود'],
    priceDate: ['تاريخ السعر'],
  },
};

/** The words the screens use since. */
const SINCE: Headings = {
  customer_open_items: { docType: ['نوع الوثيقة'] },
  supplier_open_items: { docType: ['نوع الوثيقة'] },
  items: { salePrice: ['ثمن البيع', 'الثمن'] },
  price_rules: { fixedPrice: ['الثمن الثابت'] },
  calc_price_list: { priceDate: ['تاريخ الثمن'] },
};

/** The column a file with this one heading maps to, as the upload reads it (api imports/jobs.ts suggestMapping). */
function mapsTo(target: string, heading: string): string[] {
  const fields = IMPORT_TARGET_METAS[target]!.fields.map((f) => ({ key: f.key, aliases: [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases] }));
  return Object.keys(resolveColumns([heading], fields).index);
}

describe.each([['before', BEFORE], ['since', SINCE]] as const)('Arabic column headings accepted %s the wording change', (_, headings) => {
  it('each still maps to its column', () => {
    const lost = Object.entries(headings).flatMap(([target, fields]) => Object.entries(fields)
      .flatMap(([key, words]) => words.filter((w) => !mapsTo(target, w).includes(key)).map((w) => `${target}.${key} «${w}»`)));
    expect(lost).toEqual([]);
  });
});
