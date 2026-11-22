// Bilingual fixture copy. Each row is a record in a standalone design example.
export const products = {
  discussion: [
    'messages',
    ['Équipe|الفريق', 'Message|الرسالة', 'Heure|الوقت'],
    [
      ['Atelier|الورشة', 'Les panneaux sont prêts.|الألواح جاهزة.', '08:40'],
      ['Dépôt|المستودع', 'Le camion arrive à dix heures.|ستصل الشاحنة في الساعة العاشرة.', '08:48'],
      ['Chantier|الورش', 'Réception confirmée.|تم تأكيد الاستلام.', '09:12'],
    ],
  ],
  calendrier: [
    'agenda',
    ['Heure|الوقت', 'Évènement|الموعد', 'Lieu|المكان'],
    [
      ['08:30', 'Livraison des panneaux|تسليم الألواح', 'Dépôt|المستودع'],
      ['11:00', 'Visite de chantier|زيارة الورش', 'Rabat|الرباط'],
      ['15:30', 'Revue des devis|مراجعة عروض الأسعار', 'Bureau|المكتب'],
    ],
  ],
  todo: [
    'board',
    ['À faire|للإنجاز', 'En cours|قيد الإنجاز', 'Terminé|تم'],
    [
      ['Vérifier le stock|مراجعة المخزون', 'Nadia|نادية'],
      ['Préparer le devis|إعداد عرض السعر', 'Omar|عمر'],
      ['Classer le bon signé|حفظ السند الموقّع', 'Lina|لينا'],
    ],
  ],
  rendezVous: [
    'agenda',
    ['Heure|الوقت', 'Rendez-vous|الموعد', 'Client|الزبون'],
    [
      ['09:00', 'Prise de mesures|أخذ القياسات', 'Atelier Atlas'],
      ['10:30', 'Choix des finitions|اختيار التشطيبات', 'Nadia|نادية'],
      ['14:00', 'Remise des clés|تسليم المفاتيح', 'Omar|عمر'],
    ],
  ],
  connaissances: [
    'reader',
    ['Guide|الدليل', 'Consigne|التعليمات'],
    [
      ['Réceptionner une livraison|استلام شحنة', 'Comparer les quantités au bon de livraison.|قارن الكميات بسند التسليم.'],
      ['Contrôler les pièces|فحص القطع', 'Mettre de côté les pièces endommagées.|اعزل القطع التالفة.'],
      ['Ranger le lot|ترتيب الدفعة', 'Inscrire le numéro de lot sur le bac.|اكتب رقم الدفعة على الصندوق.'],
    ],
  ],
  tableauxDeBord: [
    'bars',
    ['Activité|النشاط', 'Opérations|العمليات'],
    [
      ['Ventes|المبيعات', '36'],
      ['Achats|المشتريات', '24'],
      ['Livraisons|التسليمات', '18'],
    ],
  ],
  pointDeVente: [
    'receipt',
    ['Article|المنتج', 'Quantité|الكمية', 'Montant|المبلغ'],
    [
      ['Panneau chêne|لوح بلوط', '2', '480 DH'],
      ['Poignée acier|مقبض فولاذي', '4', '120 DH'],
      ['Charnière|مفصل', '6', '90 DH'],
    ],
  ],
  feuillesDeTemps: [
    'table',
    ['Projet|المشروع', 'Employé|الموظف', 'Durée|المدة'],
    [
      ['Menuiserie|النجارة', 'Nadia|نادية', '04:30'],
      ['Pose chantier|التركيب بالورش', 'Omar|عمر', '03:00'],
      ['Finition|التشطيب', 'Lina|لينا', '02:15'],
    ],
  ],
  planning: [
    'agenda',
    ['Horaire|التوقيت', 'Équipe|الفريق', 'Mission|المهمة'],
    [
      ['07:30', 'Pose|التركيب', 'Chantier Rabat|ورش الرباط'],
      ['08:00', 'Atelier|الورشة', 'Découpe|التقطيع'],
      ['14:00', 'Livraison|التسليم', 'Dépôt Salé|مستودع سلا'],
    ],
  ],
  assistance: [
    'board',
    ['Ouvert|مفتوح', 'En cours|قيد المعالجة', 'Résolu|تم الحل'],
    [
      ['Porte à régler|ضبط الباب', 'SAV-024'],
      ['Charnière manquante|مفصل ناقص', 'SAV-023'],
      ['Notice de montage|دليل التركيب', 'SAV-021'],
    ],
  ],
  sondages: [
    'bars',
    ['Avis sur la livraison|تقييم التسليم', 'Réponses|الإجابات'],
    [
      ['Très satisfait|راض جداً', '24'],
      ['Satisfait|راض', '16'],
      ['À améliorer|يحتاج إلى تحسين', '4'],
    ],
  ],
  qualite: [
    'checks',
    ['Contrôle|الفحص', 'Lot|الدفعة', 'Résultat|النتيجة'],
    [
      ['Longueur du panneau|طول اللوح', 'LOT-081', 'Conforme|مطابق'],
      ['État de surface|حالة السطح', 'LOT-082', 'À vérifier|للمراجعة'],
      ['Teinte du vernis|لون الطلاء', 'LOT-083', 'Conforme|مطابق'],
    ],
  ],
  codeBarres: [
    'stock',
    ['Emplacement|الموقع', 'Article|المنتج', 'Quantité|الكمية'],
    [
      ['A-01-02', 'Charnière acier|مفصل فولاذي', '48'],
      ['A-02-01', 'Panneau MDF|لوح MDF', '24'],
      ['B-03-02', 'Poignée laiton|مقبض نحاسي', '36'],
    ],
  ],
  signature: [
    'board',
    ['À envoyer|للإرسال', 'À signer|للتوقيع', 'Signé|موقّع'],
    [
      ['Devis DV-024|عرض السعر DV-024', 'Atelier Atlas'],
      ['Marché MP-017|الصفقة MP-017', 'Commune|الجماعة'],
      ['Bon de livraison BL-012|سند التسليم BL-012', 'Chantier Rabat|ورش الرباط'],
    ],
  ],
  paie: [
    'table',
    ['Salarié|الأجير', 'Bulletin|كشف الأجر', 'Net à payer|صافي الأجر'],
    [
      ['Nadia|نادية', 'PA-011', '6 250 DH'],
      ['Omar|عمر', 'PA-012', '5 750 DH'],
      ['Lina|لينا', 'PA-013', '6 100 DH'],
    ],
  ],
  presences: [
    'table',
    ['Employé|الموظف', 'Arrivée|الدخول', 'Site|الموقع'],
    [
      ['Nadia|نادية', '07:54', 'Atelier|الورشة'],
      ['Omar|عمر', '08:01', 'Rabat|الرباط'],
      ['Lina|لينا', '08:04', 'Dépôt|المستودع'],
    ],
  ],
  recrutement: [
    'board',
    ['Candidature|الترشيح', 'Entretien|المقابلة', 'Offre|العرض'],
    [
      ['Menuisier|نجار', 'Hamza|حمزة'],
      ['Cheffe de chantier|رئيسة ورش', 'Salma|سلمى'],
      ['Magasinier|أمين مستودع', 'Yassine|ياسين'],
    ],
  ],
  conges: [
    'agenda',
    ['Période|الفترة', 'Employé|الموظف', 'Motif|السبب'],
    [
      ['23–25/11', 'Nadia|نادية', 'Congé annuel|إجازة سنوية'],
      ['26/11', 'Omar|عمر', 'Récupération|راحة تعويضية'],
      ['28–30/11', 'Lina|لينا', 'Congé annuel|إجازة سنوية'],
    ],
  ],
  notesDeFrais: [
    'receipt',
    ['Dépense|النفقة', 'Référence|المرجع', 'Montant|المبلغ'],
    [
      ['Transport chantier|النقل إلى الورش', 'NF-031', '180 DH'],
      ['Fournitures|اللوازم', 'NF-032', '240 DH'],
      ['Hébergement|الإقامة', 'NF-033', '420 DH'],
    ],
  ],
  whatsapp: [
    'messages',
    ['Contact|جهة الاتصال', 'Message|الرسالة', 'Heure|الوقت'],
    [
      ['Nadia|نادية', 'Votre commande est prête.|طلبكم جاهز.', '09:12'],
      ['Atelier Atlas', 'Merci. Livraison demain ?|شكراً. هل التسليم غداً؟', '09:14'],
      ['Nadia|نادية', 'Oui, à neuf heures.|نعم، الساعة التاسعة.', '09:18'],
    ],
  ],
  iot: [
    'stock',
    ['Équipement|الجهاز', 'Site|الموقع', 'État|الحالة'],
    [
      ['Capteur de température|مستشعر الحرارة', 'Atelier|الورشة', '22 °C'],
      ['Balance|الميزان', 'Dépôt|المستودع', '14.2 kg'],
      ['Compteur machine|عدّاد الآلة', 'Découpe|التقطيع', '1 240 h'],
    ],
  ],
  applications: [
    'cards',
    ['Application|التطبيق', 'Usage|الاستخدام'],
    [
      ['Ventes|المبيعات', 'Devis et commandes|عروض الأسعار والطلبات'],
      ['Inventaire|المخزون', 'Produits et mouvements|المنتجات والحركات'],
      ['Pointage|الحضور', 'Présences du chantier|حضور عمال الورش'],
    ],
  ],
};
