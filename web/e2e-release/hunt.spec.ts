import { randomInt, randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { articles, parseArgs } from '../../api/src/cli/seed-trades/profiles';
import { appOrigin, json, op, webHeaders } from './browser';
import { activateOwner, addChecker, approveWaiting, convert, invoice, password, pin, savePrivate } from './hunt-company';
import { importOpening, previous } from './hunt-import';

const profiles = [
  { trade: 'wholesaler', label: 'Négoce', task: ['Réceptionner un carton de dix, vendre deux pièces, encaisser une partie en espèces et rapprocher le stock et la créance.', 'استلم صندوقاً من عشر قطع، وبع قطعتين، واقبض جزءاً نقداً ثم طابق المخزون والدين المتبقي.'] },
  { trade: 'construction', label: 'BTP', task: ['Ouvrir le chantier R4, affecter un ouvrier, réceptionner du matériel sur place et rapprocher le décompte et la retenue du contrat.', 'افتح ورش R4، وعيّن عاملاً واستلم المواد في الورش، ثم طابق كشف الأشغال ومبلغ الضمان مع العقد.'] },
  { trade: 'workshop', label: 'Atelier / fabrication', task: ['Réceptionner la matière première, fabriquer un lot, livrer une table et rapprocher la consommation du stock fini.', 'استلم المادة الخام، وصنّع دفعة ثم سلّم طاولة، وطابق كميات المواد المستهلكة مع مخزون المنتج النهائي.'] },
  { trade: 'services', label: 'Services', task: ['Ouvrir la mission R4, saisir et valider des heures, facturer le service et rapprocher le règlement du relevé client.', 'افتح مشروع R4 وسجّل الساعات واعتمدها. أصدر فاتورة الخدمة وطابق الساعات والدفعة مع كشف حساب العميل.'] },
] as const;

for (const [index, profile] of profiles.entries()) {
  for (const path of ['zero', 'import'] as const) {
    const lang = (index + Number(path === 'import')) % 2 ? 'ar' : 'fr';
    const viewport = lang === 'ar' ? { width: 375, height: 812 } : { width: 1280, height: 800 };
    test.describe(profile.trade + ' / ' + path + ' / ' + lang, () => {
      test.use({ locale: lang, viewport, isMobile: lang === 'ar', hasTouch: lang === 'ar' });
      test('from a demo request through the owner guide and staff PIN to the first posted invoice', async ({ page, browser }) => {
        const run = randomUUID();
        const root = mkdtempSync(join(process.env.R4_RUN_DIR!, 'hunt-' + profile.trade + '-' + path + '-'));
        const name = parseArgs([profile.trade, 'R4 ' + profile.label + ' ' + run.slice(0, 8)]).name;
        const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        const item = articles(profile.trade)[0]?.name ?? 'Journée de conseil';
        const sha = process.env.R4_SHA!;
        const description = [name, path, lang, viewport.width + ' px', date, sha, run].join(' / ');
        const issueLinks = ['S1', 'S2', 'S3'].map(level => {
          const body = [description, 'Hunter and round:', 'Steps to reproduce:', 'Expected:', 'Observed:', 'Frequency:', 'Evidence (redacted):', 'Related round: #92'].join('\n\n');
          const query = new URLSearchParams({ labels: 'swarm,release-bar,' + level, title: '[' + level + '] R4 ' + profile.label + ' – ', body });
          return '[' + level + '](https://github.com/mrdata007/mosaid/issues/new?' + query + ')';
        });
        const first = path === 'import' ? previous.invoice + 1 : 1;
        const text = (fr: string, ar: string) => lang === 'ar' ? ar : fr;
        const tasks = [
          text('Inscrire le nom du testeur, le numéro de ronde, le SHA et les heures. Vérifier la société sur les deux appareils.',
            'سجّل اسم المختبر ورقم الجولة ومعرّف الإصدار ووقت البداية والنهاية. تحقّق من اسم الشركة على الجهازين.'),
          text('Se reconnecter comme propriétaire. L’accueil de bienvenue ne revient pas. Rouvrir Premiers pas et vérifier les étapes.',
            'سجّل الدخول مجدداً بصفتك المالك. تحقّق من عدم تكرار الترحيب، ثم افتح الخطوات الأولى وراجع المراحل المكتملة.'),
          text('Se connecter avec le PIN du contrôleur. Vérifier ses droits sur la facture puis ceux du propriétaire.',
            'سجّل الدخول برمز PIN الخاص بالمراجع. راجع صلاحياته على الفاتورة وقارنها بصلاحيات المالك.'),
          path === 'import'
            ? text('Rapprocher les soldes d’ouverture des fichiers sources (client 125,50 MAD, fournisseur 73,25 MAD). Isoler la nouvelle facture. Rejouer un fichier et vérifier les doublons.',
              'طابق الرصيد الافتتاحي مع الملفات الأصلية (125.50 درهماً للعميل و73.25 للمورّد). ميّز الفاتورة الجديدة، وأعد استيراد ملف واحد ثم تحقّق من التكرار.')
            : text('Retrouver la première vente, ajouter un deuxième client et commencer une facture depuis Premiers pas.',
              'اعثر على عملية البيع الأولى، وأضف عميلاً ثانياً، ثم ابدأ فاتورة من الخطوات الأولى.'),
          text('Ouvrir la facture validée n° ' + first + ' et son PDF. Vérifier date, client, TVA et total.',
            'افتح الفاتورة المعتمدة رقم ' + first + ' وملف PDF الخاص بها. تحقّق من التاريخ والعميل والضريبة والمجموع.'),
          path === 'import' ? text('Émettre le premier avoir (n° 9), puis la deuxième facture (n° 43).',
            'أصدر أول إشعار دائن وتحقّق من رقمه 9، ثم أصدر الفاتورة الثانية وتحقّق من رقمها 43.')
            : text('Valider une deuxième facture et vérifier le numéro 2.', 'اعتمد فاتورة ثانية وتحقّق من أن رقمها 2.'),
          text(profile.task[0], profile.task[1]),
          text('Reprendre sur un autre appareil et rapprocher le montant enregistré du document imprimé.',
            'أعد تسجيل الدخول من جهاز آخر وطابق المبلغ المحفوظ مع المستند المطبوع.'),
          text('Vérifier la navigation au clavier, les libellés en français et les montants du document imprimé.',
            'بعرض 375 بكسل، تحقّق من اتجاه الكتابة ومن وضوح العناوين ولوحة الأرقام والمجاميع والمستند المطبوع.'),
        ];
        savePrivate(root, 'checklist.md', [
          '# ' + description, '', ...tasks.map(task => '- [ ] ' + task), '',
          text('Ouvrir un signalement GitHub', 'افتح بلاغاً على GitHub') + ' · ' + issueLinks.join(' · '),
          text('S1 couvre une erreur critique de montant, TVA ou stock, une fuite de droits, une perte de données ou un blocage complet. S2 couvre un flux majeur défaillant, un total erroné ou une faiblesse de sécurité. S3 couvre un défaut mineur utilisable, notamment au téléphone ou en RTL.',
            'S1 لخطأ حرج في المال أو الضريبة أو المخزون، أو كشف بيانات أو فقدانها أو توقف العمل. S2 لخلل مهم في مسار أساسي أو مجموع خاطئ أو ضعف أمني. S3 لخلل محدود يمكن تجاوزه في الواجهة أو الهاتف أو عرض العربية.'),
          '', text('Résultat et liens des signalements', 'نتيجة الجولة وروابط البلاغات'), '',
        ].join('\n'));
        console.log('Hunter checklist: ' + join(root, 'checklist.md'));
        const email = 'hunt-' + run + '@example.test';
        const ice = '000' + String(randomInt(100_000_000, 999_999_999)) + '017';
        const { companyId, sheet } = await convert(name, email, ice, profile.trade === 'construction');
        const ownerPin = pin(), staffPin = pin(), secret = password();
        savePrivate(root, 'access.json', JSON.stringify({ appOrigin, companyId, login: sheet.login, password: secret, ownerPin, staffPin }, null, 2));
        const firstLogin = await activateOwner(page, lang, sheet, email, secret, ownerPin, process.env.R4_HUNTER_RUN === '1');
        const observed = firstLogin.openedVia === 'welcome'
          ? text('Le guide s’est ouvert automatiquement.', 'فُتحت الخطوات الأولى تلقائياً.')
          : text('Le kit a ouvert le guide depuis Accueil. Vérifier le premier accès sur cet appareil.',
            'فُتحت الخطوات الأولى من الصفحة الرئيسية. تحقّق من سلوك الدخول الأول على هذا الجهاز.');
        appendFileSync(join(root, 'checklist.md'), '\n' + observed + '\n');
        const me = await op<{ id: string }>(page, 'me.company');
        expect(me.id).toBe(companyId);
        expect(await op(page, 'invoices.list')).toMatchObject({ total: 0 });
        const staff = await browser.newContext({ baseURL: appOrigin, locale: lang, viewport, isMobile: lang === 'ar', hasTouch: lang === 'ar' });
        try {
          const checker = await staff.newPage();
          await addChecker(page, checker, lang, staffPin);
          await op(page, 'company.set_legal_details', { legalName: name, legalForm: 'SARL', capitalCentimes: 100000,
            address: '1 rue fictive', city: 'Rabat', ice, taxId: '12345678', tradeRegister: '45678', tradeRegisterCity: 'Rabat', professionalTax: '34567890', cnssNumber: '1234567' });
          const customer = 'Client ' + profile.label + ' ' + run.slice(0, 8);
          const id = path === 'import' ? await importOpening(page, root, customer, 'Fournisseur R4', item, date)
            : (await op<{ id: string }>(page, 'customers.create', { name: customer, legal: { address: '2 rue fictive', city: 'Rabat', isCompany: false, paymentTermsDays: 0 } })).id;
          if (profile.trade === 'wholesaler') {
            const items = await op<{ id: string; code: string }[]>(page, 'items.list');
            const unit = async (code: string) => (await op<{ id: string; code: string }[]>(page, 'units.list')).find(u => u.code === code)
              ?? await op<{ id: string }>(page, 'units.save', { code });
            const baseUnitId = (await unit('piece')).id;
            const box = (await unit('carton')).id;
            await op(page, 'items.save', { id: items.find(row => row.code === 'R4-01')?.id,
              code: 'R4-01', name: item, baseUnitId, packagings: [{ unitId: box, factorToBase: 10 }] });
          }
          if (profile.trade === 'construction') {
            await op(page, 'company.set_construction_pack', { on: true });
            await op(page, 'chantiers.create', { clientEventId: randomUUID(), name: 'Chantier R4' });
          }
          if (profile.trade === 'services') await op(page, 'projects.create', { clientEventId: randomUUID(), name: 'Mission de conseil R4', customerId: id });
          if (profile.trade === 'workshop') {
            const fileId = randomUUID();
            await json(await page.request.post('/v1/files', { params: { id: fileId, kind: 'catalog' },
              headers: { ...webHeaders, 'content-type': 'application/octet-stream' },
              data: readFileSync(new URL('../public/icon-192.png', import.meta.url)) }), 'Upload workshop placeholder');
            const photoPath = 'file:' + fileId;
            await op(page, 'products.save_with_steps', { clientEventId: randomUUID(), product: { name: 'Table basse en chêne', photoPath },
              steps: [{ name: 'Découpe', photoPath }, { name: 'Assemblage', photoPath }] });
          }
          await approveWaiting(checker);
          const posted = await invoice(page, checker, id, item, date, 10000);
          expect(posted.number).toBe(first);
          await page.goto('/a/comptabilite/factures/' + posted.id + '?lang=' + lang);
          await expect(page.getByText(posted.display, { exact: false }).first()).toBeVisible();
          await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
          expect(page.viewportSize()?.width).toBe(viewport.width);
          const guide = await op<{ steps: { key: string; state: string }[] }>(page, 'onboarding.status');
          expect(guide.steps).toContainEqual(expect.objectContaining({ key: 'document', state: 'done' }));
          savePrivate(root, 'checker-device.json', JSON.stringify(await staff.storageState()));
          savePrivate(root, 'owner-device.json', JSON.stringify(await page.context().storageState()));
          savePrivate(root, 'result.json', JSON.stringify({ run, sha, companyId, profile: profile.trade, path, lang, viewport, firstLogin, invoice: posted, status: 'prepared' }, null, 2));
        } finally { await staff.close(); }
      });
    });
  }
}
