// Finance agent V1 template renderer (spec §5, §7, §8; audit B2, NIT bidi).
// V1 is TEMPLATE-ONLY: zero AI model calls, zero outbound network requests.
// Plurals (FR singular/plural; AR zero/one/two/few 3-10/many 11+) are chosen here on the server.
// Every figure and date in Arabic text is wrapped in Unicode LRI/PDI bidi isolates (\u2066...\u2069)
// so pasted WhatsApp text keeps numbers readable in RTL paragraphs.

import type { FinanceAlertRule, FinanceLetter } from '@erp/contract';

export const LRI = '\u2066';
export const PDI = '\u2069';

/** Formats integer centimes into whole/2-decimal DH with space thousands separator (e.g. "48 200 DH"). */
export function formatDh(centimes: number, lang: 'fr' | 'ar'): string {
  const neg = centimes < 0;
  const abs = Math.abs(Math.round(centimes));
  const whole = Math.floor(abs / 100);
  const dec = abs % 100;
  const wholeStr = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const num = dec === 0 ? wholeStr : `${wholeStr},${String(dec).padStart(2, '0')}`;
  const signed = neg ? `-${num}` : num;
  if (lang === 'ar') return `${LRI}${signed} د.م${PDI}`;
  return `${signed} DH`;
}

/** ISO YYYY-MM-DD -> DD/MM (or DD/MM/YYYY with year), bidi-isolated in Arabic. */
export function formatDateShort(iso: string, lang: 'fr' | 'ar', withYear = false): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const raw = withYear ? `${m[3]}/${m[2]}/${m[1]}` : `${m[3]}/${m[2]}`;
  return lang === 'ar' ? `${LRI}${raw}${PDI}` : raw;
}

/** Arabic plural class helper (zero / one / two / few 3..10 / many 11+). */
export function arCount(n: number, forms: { zero: string; one: string; two: string; few: string; many: string }): string {
  const k = Math.abs(Math.trunc(n));
  const num = `${LRI}${k}${PDI}`;
  if (k === 0) return forms.zero;
  if (k === 1) return forms.one;
  if (k === 2) return forms.two;
  const mod100 = k % 100;
  if (mod100 >= 3 && mod100 <= 10) return forms.few.replace('{n}', num);
  return forms.many.replace('{n}', num);
}

/** French singular/plural helper. */
export function frCount(n: number, one: string, other: string): string {
  const k = Math.abs(Math.trunc(n));
  return (k <= 1 ? one : other).replace('{n}', String(k));
}

export interface LetterRenderInput {
  weekStart: string;
  weekEnd: string;
  notEnoughData: boolean;
  sections: FinanceLetter['sections'];
}

function vatReasonFr(reason: string | undefined, pendingCount?: number): string {
  switch (reason) {
    case 'vat_not_confirmed':
      return 'régime TVA non confirmé dans les réglages';
    case 'cost_basis_ttc_with_vat':
      return 'base de coût en TTC avec TVA sur les ventes';
    case 'prorata_without_ledger':
      return 'prorata inférieur à 100 % sans comptabilité activée';
    case 'retired_vat_rate':
      return 'taux de TVA 7 % ou 14 % présent sur une pièce 2026';
    case 'pending_documents':
      return pendingCount ? `${frCount(pendingCount, '{n} pièce à vérifier', '{n} pièces à vérifier')}` : 'pièces en attente de validation';
    case 'pending_instruments':
      return 'chèques ou effets en attente d’encaissement';
    case 'cash_limit_without_ledger':
      return 'paiements espèces au-delà du plafond sans comptabilité activée';
    default:
      return 'données incomplètes';
  }
}

function vatReasonAr(reason: string | undefined, pendingCount?: number): string {
  switch (reason) {
    case 'vat_not_confirmed':
      return 'نظام الضريبة على القيمة المضافة غير مؤكد في الإعدادات';
    case 'cost_basis_ttc_with_vat':
      return 'قاعدة التكلفة تشمل الضريبة مع وجود ضريبة على المبيعات';
    case 'prorata_without_ledger':
      return 'نسبة الخصم أقل من 100% دون تفعيل المحاسبة';
    case 'retired_vat_rate':
      return 'وجود نسبة 7% أو 14% في وثيقة لسنة 2026';
    case 'pending_documents':
      return pendingCount
        ? arCount(pendingCount, {
            zero: 'وثائق قيد المراجعة',
            one: 'وثيقة واحدة قيد المراجعة',
            two: 'وثيقتان قيد المراجعة',
            few: '{n} وثائق قيد المراجعة',
            many: '{n} وثيقة قيد المراجعة',
          })
        : 'وثائق قيد المراجعة';
    case 'pending_instruments':
      return 'شيكات أو كمبيالات في انتظار التحصيل';
    case 'cash_limit_without_ledger':
      return 'أداءات نقدية تفوق السقف دون تفعيل المحاسبة';
    default:
      return 'معطيات غير مكتملة';
  }
}

export function renderLetter(input: LetterRenderInput): FinanceLetter['rendered'] {
  const { weekEnd, notEnoughData, sections } = input;
  const endFr = formatDateShort(weekEnd, 'fr');
  const endAr = formatDateShort(weekEnd, 'ar');

  const frTitle = 'Point de la semaine';
  const frAsOf = `Semaine arrêtée au dimanche ${endFr}`;
  const arTitle = 'ملخص الأسبوع المالي';
  const arAsOf = `أسبوع موقوف يوم الأحد ${endAr}`;

  if (notEnoughData) {
    const frLines = ['Pas encore assez de données pour établir votre point hebdomadaire (moins de 4 semaines d’activité).'];
    const arLines = ['لا توجد معطيات كافية بعد لإعداد ملخصك الأسبوعي (أقل من 4 أسابيع من النشاط).'];
    return {
      fr: { title: frTitle, asOfLine: frAsOf, lines: frLines, shareText: [frTitle, frAsOf, '', ...frLines].join('\n') },
      ar: { title: arTitle, asOfLine: arAsOf, lines: arLines, shareText: [arTitle, arAsOf, '', ...arLines].join('\n') },
    };
  }

  const frLines: string[] = [];
  const arLines: string[] = [];

  // 1. Cash flow
  if (sections.cashFlow) {
    const cf = sections.cashFlow;
    frLines.push(`Entrées : ${formatDh(cf.inTotalCentimes, 'fr')}, sorties : ${formatDh(cf.outTotalCentimes, 'fr')}.`);
    arLines.push(`المداخيل: ${formatDh(cf.inTotalCentimes, 'ar')}، المصاريف والأداءات: ${formatDh(cf.outTotalCentimes, 'ar')}.`);
  }

  // 2. Cash position
  if (sections.cashPosition) {
    const cp = sections.cashPosition;
    if (cp.bankCentimes !== null && cp.bankAsOf) {
      const staleFr = cp.bankStale ? ` Solde banque daté du ${formatDateShort(cp.bankAsOf, 'fr')} : mettez-le à jour.` : '';
      const staleAr = cp.bankStale ? ` رصيد البنك بتاريخ ${formatDateShort(cp.bankAsOf, 'ar')}: يرجى تحديثه.` : '';
      frLines.push(
        `Trésorerie : caisse ${formatDh(cp.cashCentimes, 'fr')}, banque ${formatDh(cp.bankCentimes, 'fr')} (au ${formatDateShort(cp.bankAsOf, 'fr')}).${staleFr}`,
      );
      arLines.push(
        `الخزينة: الصندوق ${formatDh(cp.cashCentimes, 'ar')}، البنك ${formatDh(cp.bankCentimes, 'ar')} (بتاريخ ${formatDateShort(cp.bankAsOf, 'ar')}).${staleAr}`,
      );
    } else {
      frLines.push(`Trésorerie : caisse ${formatDh(cp.cashCentimes, 'fr')}, solde banque à renseigner.`);
      arLines.push(`الخزينة: الصندوق ${formatDh(cp.cashCentimes, 'ar')}، رصيد البنك غير محدد.`);
    }
  }

  // 3. Late customers
  if (sections.lateCustomers) {
    const lc = sections.lateCustomers;
    const visFr = lc.visibleForYou ? ' (visible pour vous)' : '';
    const visAr = lc.visibleForYou ? ' (الظاهر لك)' : '';
    if (lc.totalCount === 0) {
      frLines.push(`Clients en retard : aucun${visFr}.`);
      arLines.push(`الزبناء المتأخرون: لا يوجد${visAr}.`);
    } else {
      const moreFr = lc.moreCount > 0 ? ` et ${lc.moreCount} autres` : '';
      const moreAr = lc.moreCount > 0 ? ` و${LRI}${lc.moreCount}${PDI} آخرون` : '';
      frLines.push(
        `${frCount(lc.totalCount, '{n} client en retard', '{n} clients en retard')} (${formatDh(lc.totalCentimes, 'fr')})${moreFr}${visFr}.`,
      );
      arLines.push(
        `${arCount(lc.totalCount, {
          zero: 'لا يوجد زبون متأخر',
          one: 'زبون واحد متأخر',
          two: 'زبونان متأخران',
          few: '{n} زبناء متأخرون',
          many: '{n} زبوناً متأخراً',
        })} (${formatDh(lc.totalCentimes, 'ar')})${moreAr}${visAr}.`,
      );
    }
  }

  // 4. Bills due in 14 days
  if (sections.billsDue) {
    const bd = sections.billsDue;
    if (bd.count === 0) {
      frLines.push('Factures fournisseurs à payer sous 14 jours : aucune.');
      arLines.push('فواتير الموردين المستحقة خلال 14 يوماً: لا توجد.');
    } else {
      frLines.push(
        `À payer sous 14 jours : ${frCount(bd.count, '{n} facture fournisseur', '{n} factures fournisseurs')} (${formatDh(bd.totalCentimes, 'fr')}).`,
      );
      arLines.push(
        `مستحق خلال 14 يوماً: ${arCount(bd.count, {
          zero: 'لا توجد فاتورة مورد',
          one: 'فاتورة مورد واحدة',
          two: 'فاتورتا مورد',
          few: '{n} فواتير موردين',
          many: '{n} فاتورة مورد',
        })} (${formatDh(bd.totalCentimes, 'ar')}).`,
      );
    }
  }

  // 5. VAT line ("TVA de la période (estimation)")
  if (sections.vat) {
    const v = sections.vat;
    // S-2: legal deadline is ALWAYS télédéclaration; optional vat_deadline_day is labelled "rappel interne".
    const remFr = v.reminderDate ? `, rappel interne : ${formatDateShort(v.reminderDate, 'fr', true)}` : '';
    const remAr = v.reminderDate ? `، تذكير داخلي: ${formatDateShort(v.reminderDate, 'ar', true)}` : '';
    const dlFr = v.deadline ? ` (échéance télédéclaration : ${formatDateShort(v.deadline, 'fr', true)}${remFr})` : '';
    const dlAr = v.deadline ? ` (آخر أجل للتصريح: ${formatDateShort(v.deadline, 'ar', true)}${remAr})` : '';
    if (!v.computed) {
      frLines.push(`TVA de la période (estimation) : Non calculé — ${vatReasonFr(v.reason, v.pendingCount)}.`);
      arLines.push(`الضريبة على القيمة المضافة للفترة (تقدير): غير محسوبة — ${vatReasonAr(v.reason, v.pendingCount)}.`);
    } else {
      const srcFr = v.source === 'ledger_vat_return' ? 'selon votre déclaration' : 'estimation';
      const srcAr = v.source === 'ledger_vat_return' ? 'حسب تصريحك' : 'تقدير';
      frLines.push(
        `TVA de la période (${srcFr}) : collectée ${formatDh(v.collectedCentimes ?? 0, 'fr')}, déductible ${formatDh(v.deductibleCentimes ?? 0, 'fr')}, hors crédit reporté${dlFr}.`,
      );
      arLines.push(
        `الضريبة على القيمة المضافة للفترة (${srcAr}): محصلة ${formatDh(v.collectedCentimes ?? 0, 'ar')}، قابلة للخصم ${formatDh(v.deductibleCentimes ?? 0, 'ar')}، دون احتساب الرصيد المرحل${dlAr}.`,
      );
    }
  }

  // 6. Open alerts count
  if (sections.openAlertsCount > 0) {
    frLines.push(`${frCount(sections.openAlertsCount, '{n} point à vérifier', '{n} points à vérifier')}.`);
    arLines.push(
      `${arCount(sections.openAlertsCount, {
        zero: 'لا توجد نقاط للمراجعة',
        one: 'نقطة واحدة للمراجعة',
        two: 'نقطتان للمراجعة',
        few: '{n} نقاط للمراجعة',
        many: '{n} نقطة للمراجعة',
      })}.`,
    );
  }

  return {
    fr: {
      title: frTitle,
      asOfLine: frAsOf,
      lines: frLines,
      shareText: [frTitle, frAsOf, '', ...frLines].join('\n'),
    },
    ar: {
      title: arTitle,
      asOfLine: arAsOf,
      lines: arLines,
      shareText: [arTitle, arAsOf, '', ...arLines].join('\n'),
    },
  };
}

export interface AlertSummaryInput {
  rule: FinanceAlertRule;
  supplierName: string | null;
  itemName: string | null;
  locationName: string | null;
  amountCentimes: number | null;
  metrics: Record<string, unknown>;
}

/** Neutral FR & AR one-line summaries for every alert rule (never accuses a person or uses "vol"). */
export function renderAlertSummary(a: AlertSummaryInput): { fr: string; ar: string } {
  const m = a.metrics;
  const item = a.itemName ?? 'article';
  const sup = a.supplierName ?? 'fournisseur';
  const loc = a.locationName ?? 'dépôt';

  switch (a.rule) {
    case 'A1_purchase': {
      const pct = Number(m.pctDiff ?? 0);
      const sign = pct >= 0 ? `+${pct}` : `${pct}`;
      return {
        fr: `Prix d’achat inhabituel pour ${item} (${sup}) : ${sign} % par rapport à la médiane récente — à vérifier.`,
        ar: `ثمن شراء غير معتاد للمنتج ${item} (${sup}): ${LRI}${sign}%${PDI} مقارنة بالثمن المعتاد — يرجى المراجعة.`,
      };
    }
    case 'A1_sale': {
      const pct = Number(m.pctDiff ?? 0);
      return {
        fr: `Prix de vente bas pour ${item} : ${pct} % par rapport à la médiane récente — à vérifier.`,
        ar: `ثمن بيع منخفض للمنتج ${item}: ${LRI}${pct}%${PDI} مقارنة بالثمن المعتاد — يرجى المراجعة.`,
      };
    }
    case 'A2_bill': {
      const days = Number(m.daysApart ?? 0);
      const amtFr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'fr') : '';
      const amtAr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'ar') : '';
      return {
        fr: `Facture fournisseur peut-être en double (${sup}, ${amtFr}, ${frCount(days, '{n} jour d’écart', '{n} jours d’écart')}) — à vérifier.`,
        ar: `فاتورة مورد يحتمل تكرارها (${sup}، ${amtAr}، فارق ${LRI}${days}${PDI} يوم) — يرجى المراجعة.`,
      };
    }
    case 'A2_expense': {
      const amtFr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'fr') : '';
      const amtAr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'ar') : '';
      return {
        fr: `Dépense peut-être en double le même jour (${amtFr}) — à vérifier.`,
        ar: `مصروف يحتمل تكراره في نفس اليوم (${amtAr}) — يرجى المراجعة.`,
      };
    }
    case 'A3_cash_nodoc': {
      const amtFr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'fr') : '';
      const amtAr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'ar') : '';
      return {
        fr: `Sortie de caisse sans pièce liée (${amtFr}) — à vérifier.`,
        ar: `خروج نقدي من الصندوق بدون وثيقة مرتبطة (${amtAr}) — يرجى المراجعة.`,
      };
    }
    case 'A3_cash_count': {
      const amtFr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'fr') : '';
      const amtAr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'ar') : '';
      return {
        fr: `Écart d’inventaire de caisse (${amtFr}) — à vérifier.`,
        ar: `فارق في جرد الصندوق (${amtAr}) — يرجى المراجعة.`,
      };
    }
    case 'A3_cash_limit': {
      // Accountant-side answer (CGI art. 106-II, NC 726) + NIT-5: follow the company's cash_deduction_mode (excess vs all).
      const excess = Number(m.excessCentimes ?? 0);
      const periodFr = m.periodKind === 'month' ? 'du mois' : 'du jour';
      const periodAr = m.periodKind === 'month' ? 'الشهر' : 'اليوم';
      const isAll = m.cashDeductionMode === 'all';
      return {
        fr: isAll
          ? `Paiements en espèces à ${sup} au-delà de la limite ${periodFr} (excédent ${formatDh(excess, 'fr')} : selon votre réglage, la déduction TVA du règlement concerné peut être perdue, à vérifier avec votre comptable).`
          : `Paiements en espèces à ${sup} au-delà de la limite ${periodFr} (excédent ${formatDh(excess, 'fr')} : seule la part au-delà perd sa déduction TVA, à vérifier avec votre comptable).`,
        ar: isAll
          ? `أداءات نقدية للمورد ${sup} تجاوزت سقف ${periodAr} (الفائض ${formatDh(excess, 'ar')}: حسب إعداداتكم، قد يفقد الأداء المعني حق خصم الضريبة، يرجى التحقق مع محاسبك).`
          : `أداءات نقدية للمورد ${sup} تجاوزت سقف ${periodAr} (الفائض ${formatDh(excess, 'ar')}: الجزء الزائد فقط يفقد حق خصم الضريبة، يرجى التحقق مع محاسبك).`,
      };
    }
    case 'A4_stock': {
      const pct = Number(m.pctLoss ?? 0);
      const valPartFr = a.amountCentimes !== null ? ` (${formatDh(a.amountCentimes, 'fr')})` : '';
      const valPartAr = a.amountCentimes !== null ? ` (${formatDh(a.amountCentimes, 'ar')})` : '';
      return {
        fr: `Écart de stock important sur ${item} (${loc}) : ${pct} % de la quantité${valPartFr} — à vérifier.`,
        ar: `فارق مخزون ملحوظ في ${item} (${loc}): ${LRI}${pct}%${PDI} من الكمية${valPartAr} — يرجى المراجعة.`,
      };
    }
    case 'A5_customer': {
      const amtFr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'fr') : '';
      const amtAr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'ar') : '';
      const partner = typeof m.partnerName === 'string' ? m.partnerName : 'client';
      return {
        fr: `Paiement client non affecté depuis plus de 7 jours (${partner}, ${amtFr}) — à vérifier.`,
        ar: `دفعة زبون غير مخصصة لأكثر من 7 أيام (${partner}، ${amtAr}) — يرجى المراجعة.`,
      };
    }
    case 'A5_supplier': {
      const amtFr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'fr') : '';
      const amtAr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'ar') : '';
      return {
        fr: `Paiement fournisseur supérieur aux factures couvertes (${sup}, ${amtFr}) — à vérifier.`,
        ar: `أداء لمورد يفوق الفواتير المغطاة (${sup}، ${amtAr}) — يرجى المراجعة.`,
      };
    }
    case 'A6_cash_sale': {
      // CGI art. 193: cash sale >= 20 000 DH per transaction, 6 % fine risk for seller (listed exceptions)
      const amtFr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'fr') : '';
      const amtAr = a.amountCentimes !== null ? formatDh(a.amountCentimes, 'ar') : '';
      const partner = typeof m.partnerName === 'string' ? m.partnerName : 'client';
      return {
        fr: `Encaissement en espèces de ${amtFr} (${partner}, CGI art. 193 : risque d’amende de 6 % hors exceptions légales) — à vérifier avec votre comptable.`,
        ar: `تحصيل نقدي بقيمة ${amtAr} (${partner}، المادة 193 من المدونة العامة للضرائب: احتمال غرامة 6% خارج الاستثناءات) — يرجى التحقق مع محاسبك.`,
      };
    }
    // 1639: the owner's own rules, said with their limit
    case 'B1_bill':
    case 'B2_expense':
    case 'B3_payment':
    case 'B4_till': {
      // the spaces inside an amount never break onto two lines
      const dh = (c: number, l: 'fr' | 'ar') => formatDh(c, l).replace(/ /g, '\u00a0');
      const amt = a.amountCentimes ?? 0;
      const limit = Number(m.limitCentimes ?? 0);
      const till = typeof m.registerName === 'string' ? m.registerName : null;
      const what = {
        B1_bill: [`Facture fournisseur de ${dh(amt, 'fr')} (${sup})`, `فاتورة مورد بقيمة ${dh(amt, 'ar')} (${sup})`],
        B2_expense: [`Dépense de ${dh(amt, 'fr')}`, `مصروف بقيمة ${dh(amt, 'ar')}`],
        B3_payment: [`Paiement de ${dh(amt, 'fr')} à ${sup}`, `أداء بقيمة ${dh(amt, 'ar')} للمورد ${sup}`],
        B4_till: [`${till ? `La caisse « ${till} »` : 'La caisse'} contient ${dh(amt, 'fr')}`, `يوجد ${dh(amt, 'ar')} في الصندوق${till ? ` «${till}»` : ''}`],
      }[a.rule];
      return {
        fr: `${what[0]} : au-dessus de votre limite de ${dh(limit, 'fr')}.`,
        ar: `${what[1]}: فوق الحد الذي اخترته، ${dh(limit, 'ar')}.`,
      };
    }
  }
}
