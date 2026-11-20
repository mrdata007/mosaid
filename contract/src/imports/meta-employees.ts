// Import target T5 "Employés et journaliers" (plan 2026-11-19 §3 T5): the columns as the web and the
// API see them. The line rules live in api/src/imports/targets/employees.ts.
// CIN and N° CNSS are personal (`pii`): masked in every preview, message and report, never logged.
// The pay columns are offered only to a caller holding wages.edit (`needs`); the engine refuses a
// mapping that forces them (403 forbidden_role).
import type { ImportTargetMeta } from './fields.js';

export const EMPLOYEES_IMPORT_META: ImportTargetMeta = {
  key: 'employees',
  labelFr: 'Employés et journaliers',
  pack: false,
  maxRows: 5000,
  partial: true,
  needs: ['employees.edit'],
  fields: [
    {
      key: 'displayName',
      labelFr: 'Nom',
      labelAr: 'الاسم',
      aliases: ['Nom complet', 'Nom et prénom', 'Nom prénom', 'Prénom et nom', 'Employé', 'Salarié', 'Ouvrier', 'Name', 'الاسم الكامل', 'الاسم و النسب'],
      required: true,
      kind: 'text',
      example: 'Karim Benali',
      help: '80 caractères au plus.',
    },
    {
      key: 'matricule',
      labelFr: 'Matricule',
      labelAr: 'رقم التسجيل',
      aliases: ['N° matricule', 'No matricule', 'Numéro matricule', 'Mle', 'Code employé', 'Code salarié', 'الرقم التسلسلي'],
      kind: 'code',
      example: 'E-0042',
      help: 'Facultatif. Permet d’importer deux personnes du même nom.',
    },
    {
      key: 'workerKind',
      labelFr: 'Type',
      labelAr: 'النوع',
      aliases: ['Statut', 'Catégorie', 'Type de contrat', 'Contrat'],
      kind: 'choice',
      example: 'journalier',
      help: 'permanent, journalier ou tâcheron. Vide : le type de la liste.',
    },
    { key: 'trade', labelFr: 'Métier', labelAr: 'المهنة', aliases: ['Fonction', 'Poste', 'Spécialité', 'Qualification', 'الحرفة'], kind: 'text', example: 'Maçon', help: '60 caractères au plus.' },
    {
      key: 'idNumber',
      labelFr: 'CIN',
      labelAr: 'رقم البطاقة الوطنية',
      aliases: ['N° CIN', 'No CIN', 'Numéro CIN', 'CNI', 'Carte nationale', 'Carte d’identité', "Carte d'identité", 'البطاقة الوطنية', 'ب.و'],
      kind: 'code',
      pii: true,
      example: 'AB123456',
      help: '4 à 20 lettres ou chiffres. Ouvre le contrôle d’identité du Checker.',
    },
    {
      key: 'cnssNumber',
      labelFr: 'N° CNSS',
      labelAr: 'رقم الضمان الاجتماعي',
      aliases: ['CNSS', 'No CNSS', 'Numéro CNSS', 'Immatriculation CNSS'],
      kind: 'code',
      pii: true,
      example: '123456789',
    },
    {
      key: 'hiredOn',
      labelFr: "Date d'embauche",
      labelAr: 'تاريخ التوظيف',
      aliases: ['Date d’embauche', 'Embauche', 'Date d’entrée', "Date d'entrée", 'Entrée', 'Date embauche'],
      kind: 'date',
      example: '2025-03-01',
      help: 'JJ/MM/AAAA ou AAAA-MM-JJ.',
    },
    {
      key: 'payBasis',
      labelFr: 'Base de paie',
      labelAr: 'أساس الأجر',
      aliases: ['Mode de paie', 'Mode de paiement du salaire', 'Payé au'],
      kind: 'choice',
      example: 'jour',
      help: 'mois, jour, heure ou tâche.',
      needs: ['wages.edit'],
    },
    {
      key: 'dayRateCentimes',
      labelFr: 'Taux journalier',
      labelAr: 'الأجر اليومي',
      aliases: ['Salaire journalier', 'Prix de la journée', 'Journée', 'Tarif journalier'],
      kind: 'money',
      example: '150,00',
      help: 'En dirhams.',
      needs: ['wages.edit'],
    },
  ],
};
