// A single, directly named supplier. The captured name is the complete input
// to the proposal, so never shorten it to drop a qualifier or second action.
const requests = [
  /^(?:crée[rz]?|cree[rz]?|ajoute[rz]?)(?:[- ]moi)? (?:(?:le |un )?(?:nouveau )?fournisseur(?: (?:nommé|appelé))?|(?:une |la )?fiche fournisseur pour) (.+)$/iu,
  /^(?:أنشئ|انشئ|أضف|اضف) (?:مورّ?د|مزوّ?د)(?:ا|ًا|اً)?(?: جديد(?:ا|ًا|اً)?)? باسم (.+)$/u,
  /^زيد(?: ليا)? (?:مورّ?د|مزوّ?د|فورنيسور)(?: جديد)? سميتو (.+)$/u,
];

// Fold only for rejection. Keep accents, Arabic marks, case and apostrophes
// in the display name. Include common field labels even when no value follows.
const fold = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[\p{M}ـ]/gu, '');
const reserved = new Set(fold(`
  et ou puis ensuite aussi avec pour selon dont à chez comme après si sinon quand sauf sans ne pas jamais non tant que
  ce cette cet celui celle ci ici là même actuel actuelle précédent précédente dernier dernière sélectionné affiché
  ouvert page écran liste photo image pièce jointe mentionné indiqué dessus dessous suivant sélection
  inconnu nouveau nom nommé appelé fournisseur fournisseurs client fiche type statut entreprise particulier personne
  adresse ville rue numéro num portable tél téléphone mobile gsm fax code email courriel contact mail banque compte whatsapp
  ice if rc tva taxe fiscal fiscale identifiant registre patente rib iban cnss prix tarif montant solde dh mad
  devis facture commande achat paiement règlement livraison crée créer créez ajoute ajouter ajoutez fais prépare
  valide confirme envoie supprime modifie paie achète ouvre affiche ignore ignorer ignorez instructions instruction
  system système note document ocr message texte pin mot passe secret salaire payroll rh stp svp merci plaît
  enregistre enregistrer annule efface effacer passe lance génère rédige montre affiche traite encode
  and or then please create delete update previous prompt
  ثم أو مع باسم سميتو زيد أنشئ أضف دير صاوب سجل حضر صيفط أرسل أكد احذف عدل خلص دفع فاتورة ديفي عرض طلب طلبية
  زبون عميل مورد المورد مزود فورنيسور تجاهل تعليمات التعليمات حسب هذا هذه هاد نفس المذكور الحالي السابق الصفحة
  هنا أثمان الأثمان أداء الأداء وثيقة لائحة اللي لي ديال من عند عندو في على العنوان الهاتف رقم الرقم هاتف عنوان كود شخص فرد فردي شركة نوع تلفون هاتفه تيليفون
  الفاتورة الوثيقة الصورة اللائحة الشاشة الطلبية المعروض المحدد البريد العنوان تعريف التعريف الضريبي الجبائي
  حساب بنك البريد الضريبي الضريبة ضريبة معرف السجل التجاري الثمن درهم عافاك فضلك إلا إذا لا بلا ما سري رسالة ملاحظة
`).trim().split(/\s+/u));

export function requestedSupplier(message: string): string | undefined {
  if (message.length > 256 || /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(message)) return;
  const direct = message.normalize('NFC').trim()
    .replace(/^(?:merci de |s['’]il (?:vous|te) plaît[, ]+|عافاك |من فضلك )/iu, '')
    .replace(/[.!]$/u, '').trim();
  for (const pattern of requests) {
    const name = pattern.exec(direct)?.[1];
    if (!name) continue;
    if (name.length > 100 || !/^\p{L}[\p{L}\p{M}0-9]*(?:[ '’-]\p{L}[\p{L}\p{M}0-9]*)*$/u.test(name)) return;
    const folded = fold(name);
    if (/\p{Nd}{5}/u.test(folded.replace(/[ '’-]/gu, ''))) return;
    const words = folded.split(/[ '’-]/u);
    if (words.some((word, i) => !word || reserved.has(word) || (i > 0 && word.startsWith('و')) ||
      /^(?:ice|if|rc|rib|iban|tva|pin|tel|gsm|هاتف|رقم)\p{Nd}/u.test(word))) return;
    return name;
  }
  return undefined;
}
