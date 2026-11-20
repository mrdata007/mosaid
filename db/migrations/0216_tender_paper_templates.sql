-- 0216: real-tenders test fixes (2026-11-20), the papers of a tender.
--
-- 1. Paper templates for fournitures and services. Only travaux had one (0068), so "Appliquer le modèle" on a
--    supplies or services tender added nothing. The dossier administratif is the same for every nature
--    (déclaration sur l'honneur, pouvoirs, caution provisoire, attestations fiscale / CNSS, registre de
--    commerce); the technical envelope differs. app._seed_tender_templates restated from 0068 (new companies
--    get all three natures); every existing company gets the new natures where it has no template of that
--    nature yet (a company that wrote its own is left as it is).
-- 2. Paper types typed by hand before the picker: the Documents box turned every accent or space into "_"
--    ("Références" -> r_f_rences, "Registre de commerce" -> registre_de_commerce), so those papers never
--    matched a tender's paper. The known variants of the eight vault types are put back to the vault code, on
--    the company papers (drive_documents) and on the tenders' papers (tender_requirements). Nothing else moves.

-- ---------------------------------------------------------------------------------------------
-- 1. Templates
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._seed_tender_templates(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.tender_requirement_templates (company_id, nature, envelope, label, asked_from, doc_type, position)
    SELECT p_company, s.nature, s.envelope, s.label, s.asked_from, s.doc_type, s.pos
      FROM (VALUES
        ('travaux', 'administratif', 'Déclaration sur l''honneur', 'tous', NULL, 10),
        ('travaux', 'administratif', 'Pièces justifiant les pouvoirs du signataire', 'tous', 'pouvoirs', 20),
        ('travaux', 'administratif', 'Récépissé de la caution provisoire', 'tous', NULL, 30),
        ('travaux', 'administratif', 'Certificat de qualification et de classification', 'tous', 'certificat_qualification', 40),
        ('travaux', 'administratif', 'Attestation de situation fiscale', 'attributaire', 'attestation_fiscale', 50),
        ('travaux', 'administratif', 'Attestation CNSS', 'attributaire', 'attestation_cnss', 60),
        ('travaux', 'administratif', 'Certificat d''immatriculation au registre de commerce', 'attributaire', 'registre_commerce', 70),
        ('travaux', 'technique', 'Note sur les moyens humains et techniques', 'tous', NULL, 80),
        ('travaux', 'technique', 'Attestations de références', 'tous', 'references', 90),
        ('travaux', 'offre_financiere', 'Acte d''engagement', 'tous', NULL, 100),
        ('travaux', 'offre_financiere', 'Bordereau des prix — détail estimatif', 'tous', NULL, 110),
        -- 0216: fournitures
        ('fournitures', 'administratif', 'Déclaration sur l''honneur', 'tous', NULL, 10),
        ('fournitures', 'administratif', 'Pièces justifiant les pouvoirs du signataire', 'tous', 'pouvoirs', 20),
        ('fournitures', 'administratif', 'Récépissé de la caution provisoire', 'tous', NULL, 30),
        ('fournitures', 'administratif', 'Attestation de situation fiscale', 'attributaire', 'attestation_fiscale', 50),
        ('fournitures', 'administratif', 'Attestation CNSS', 'attributaire', 'attestation_cnss', 60),
        ('fournitures', 'administratif', 'Certificat d''immatriculation au registre de commerce', 'attributaire', 'registre_commerce', 70),
        ('fournitures', 'technique', 'Dossier technique (fiches techniques, prospectus, échantillons)', 'tous', NULL, 80),
        ('fournitures', 'technique', 'Attestations de références', 'tous', 'references', 90),
        ('fournitures', 'offre_financiere', 'Acte d''engagement', 'tous', NULL, 100),
        ('fournitures', 'offre_financiere', 'Bordereau des prix — détail estimatif', 'tous', NULL, 110),
        -- 0216: services
        ('services', 'administratif', 'Déclaration sur l''honneur', 'tous', NULL, 10),
        ('services', 'administratif', 'Pièces justifiant les pouvoirs du signataire', 'tous', 'pouvoirs', 20),
        ('services', 'administratif', 'Récépissé de la caution provisoire', 'tous', NULL, 30),
        ('services', 'administratif', 'Attestation de situation fiscale', 'attributaire', 'attestation_fiscale', 50),
        ('services', 'administratif', 'Attestation CNSS', 'attributaire', 'attestation_cnss', 60),
        ('services', 'administratif', 'Certificat d''immatriculation au registre de commerce', 'attributaire', 'registre_commerce', 70),
        ('services', 'technique', 'Note méthodologique', 'tous', NULL, 80),
        ('services', 'technique', 'Moyens humains et références du personnel', 'tous', NULL, 85),
        ('services', 'technique', 'Attestations de références', 'tous', 'references', 90),
        ('services', 'offre_financiere', 'Acte d''engagement', 'tous', NULL, 100),
        ('services', 'offre_financiere', 'Bordereau des prix — détail estimatif', 'tous', NULL, 110))
        AS s (nature, envelope, label, asked_from, doc_type, pos)
     WHERE NOT EXISTS (SELECT 1 FROM public.tender_requirement_templates m WHERE m.company_id = p_company AND m.nature = s.nature)
        OR s.nature = 'travaux'
    ON CONFLICT DO NOTHING
  $$;

-- Existing companies: the two new natures, where the company has none of that nature (the function skips a
-- nature that already has a template; travaux rows already there are kept by ON CONFLICT).
SELECT app._seed_tender_templates(c.id) FROM public.companies c;

-- ---------------------------------------------------------------------------------------------
-- 2. Hand-typed paper types back to the vault codes
-- ---------------------------------------------------------------------------------------------

UPDATE public.drive_documents d SET doc_type = m.good
  FROM (VALUES
  ('r_f_rences', 'references'),
  ('r_f_rence', 'references'),
  ('attestations_de_references', 'references'),
  ('attestations_de_r_f_rences', 'references'),
  ('attestation_de_references', 'references'),
  ('attestation_de_r_f_rences', 'references'),
  ('registre_de_commerce', 'registre_commerce'),
  ('registre_du_commerce', 'registre_commerce'),
  ('rc', 'registre_commerce'),
  ('certificat_de_qualification', 'certificat_qualification'),
  ('certificat_de_qualification_et_de_classification', 'certificat_qualification'),
  ('attestation_de_situation_fiscale', 'attestation_fiscale'),
  ('attestation_fiscale_', 'attestation_fiscale'),
  ('cnss', 'attestation_cnss'),
  ('attestation_de_cnss', 'attestation_cnss'),
  ('attestation_de_la_cnss', 'attestation_cnss'),
  ('pouvoir', 'pouvoirs'),
  ('statut', 'statuts'),
  ('assurances', 'assurance'),
  ('attestation_d_assurance', 'assurance')) AS m (bad, good)
 WHERE d.doc_type = m.bad AND d.purged_at IS NULL;

UPDATE public.tender_requirements r SET doc_type = m.good
  FROM (VALUES
  ('r_f_rences', 'references'),
  ('r_f_rence', 'references'),
  ('attestations_de_references', 'references'),
  ('attestations_de_r_f_rences', 'references'),
  ('attestation_de_references', 'references'),
  ('attestation_de_r_f_rences', 'references'),
  ('registre_de_commerce', 'registre_commerce'),
  ('registre_du_commerce', 'registre_commerce'),
  ('rc', 'registre_commerce'),
  ('certificat_de_qualification', 'certificat_qualification'),
  ('certificat_de_qualification_et_de_classification', 'certificat_qualification'),
  ('attestation_de_situation_fiscale', 'attestation_fiscale'),
  ('attestation_fiscale_', 'attestation_fiscale'),
  ('cnss', 'attestation_cnss'),
  ('attestation_de_cnss', 'attestation_cnss'),
  ('attestation_de_la_cnss', 'attestation_cnss'),
  ('pouvoir', 'pouvoirs'),
  ('statut', 'statuts'),
  ('assurances', 'assurance'),
  ('attestation_d_assurance', 'assurance')) AS m (bad, good)
 WHERE r.doc_type = m.bad;
