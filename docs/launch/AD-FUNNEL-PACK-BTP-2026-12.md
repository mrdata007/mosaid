# Ad Funnel Launch Kit — Pack Excel & Outils Marchés publics & BTP (Maroc)

**Target vertical:** BTP contractors & public-procurement bidders (`Marchés` plan — **1 600 DH HT/mois** / 16 000 DH HT/an, unlimited users, 11 000 Crédits IA/month; `Pro` — **799 DH HT/mois** for BTP-only teams).  
**Channels & languages:** Meta Ads (Facebook + Instagram) in French and Arabic/Darija.  
**Conversion paths:**
1. **Email path:** `https://mosaid.ma/pack-btp/` (FR) & `https://mosaid.ma/pack-btp/ar.html` (AR) → Brevo double opt-in (`offre=pack-btp`) → `https://mosaid.ma/pack-btp/merci/` (instant ZIP download + 4 calculators + `Marchés` 7-day trial CTA) → 3-email welcome sequence.
2. **WhatsApp path:** 1-click button on `/pack-btp/` OR Click-to-WhatsApp Meta ads sending `PACK BTP` (FR) / `باك BTP` (AR) → instant free 24-hour customer service window reply from Mosaid's WhatsApp sales bot (0 Brevo quota, 0 Meta template cost).

---

## 1. Server & External Configuration (Go-Live Order)

> Never commit or paste secrets in chat. All settings below live in `/etc/mosaid/mosaid.env` or external dashboards.

1. **Brevo (Free plan, ~300 emails/day shared):**
   - Create a dedicated list: **« Pack BTP & Marchés publics »** → note its numeric ID (`BREVO_PACK_BTP_LIST_ID`).
   - Create a double opt-in confirmation template (carrying `{{ doubleoptin }}` and `{{ contact.PRENOM }}`, redirecting to `https://mosaid.ma/pack-btp/merci/` — overridden dynamically per language by API) → note its numeric ID (`BREVO_PACK_BTP_DOI_TEMPLATE_ID`).
   - Confirm text contact attributes exist: `PRENOM`, `SECTEUR`, `SOURCE`.
2. **Server `/etc/mosaid/mosaid.env`:**
   - Set `BREVO_PACK_BTP_LIST_ID=<id>` and `BREVO_PACK_BTP_DOI_TEMPLATE_ID=<id>`.
   - Restart `api` and verify `guide-leads-sync --dry-run` shows `"offers":["guide-2027","pack-btp"]` (or `["pack-btp"]`).
3. **Meta Pixel (optional, Law 09-08 consent-gated):**
   - Create/copy your numeric Meta Pixel ID in Meta Events Manager.
   - Set `META_PIXEL_ID` in `landing/consent.js` and deploy site (`mosaid-deploy-site.sh`).
   - Verify in Meta Test Events that zero requests fire before clicking **Accepter**, and `PageView`, `ViewContent`, `Lead`, and `StartTrial` fire cleanly after **Accepter** (zero PII).

---

## 2. Meta Ads Campaign Structure & Ready-to-Paste Copy

> **Budget pacing (no spend without Ali's explicit approval):** Start with **150–200 DH/day** split evenly across the 4 ad sets for 5 days (~750–1 000 DH learning phase), pause the bottom 2 sets, scale the top 2. On Brevo Free (300 emails/day total), keep new email leads **≤ 50–60/day** and shift excess spend to **Set 4 (Click-to-WhatsApp)** which uses zero Brevo quota.

### Ad Set 1 — French · Appels d'offres & BPDE
- **Destination:** `https://mosaid.ma/pack-btp/?utm_source=meta&utm_medium=paid&utm_campaign=pack_btp_v1&utm_content=fr_bpde`
- **Creative:** Existing vertical video `promo-07-marches-publics.mp4` (9:16) or static carousel showing BPDE + Prix de référence.
- **Primary text:**
  > Vous répondez aux appels d’offres publics au Maroc ?
  > Téléchargez gratuitement le **Pack Excel & Outils Marchés publics & BTP** :
  > ✓ BPDE + checklist du dossier administratif (décret 2-22-431)
  > ✓ Attachement mensuel + feuille de métré
  > ✓ Décompte provisoire (retenue de garantie 10 % plafonnée à 7 %)
  > ✓ Révision des prix (index BAT6) & feuille de pointage chantier
  > ✓ Accès direct aux 4 calculateurs en ligne (prix de référence, retenue 7 %, BAT6, marge)
- **Headline:** `Pack gratuit : 5 Excel Marchés publics & BTP`
- **CTA button:** `Télécharger`

### Ad Set 2 — French · Décomptes, Retenue 7 % & Chantier
- **Destination:** `https://mosaid.ma/pack-btp/?utm_source=meta&utm_medium=paid&utm_campaign=pack_btp_v1&utm_content=fr_decompte`
- **Creative:** Existing vertical video `promo-03-btp-chantiers-pointage.mp4` (9:16).
- **Primary text:**
  > Fini les erreurs de cumul sur vos attachements et décomptes provisoires.
  > Récupérez nos **5 classeurs Excel BTP prêts à l’emploi** (CCAG-Travaux) : attachement, décompte avec plafond 7 % automatique, révision BAT6, BPDE et pointage ouvriers — 100 % gratuits, sans carte bancaire.
- **Headline:** `5 modèles Excel BTP gratuits (CCAG-Travaux)`
- **CTA button:** `Télécharger`

### Ad Set 3 — Arabic / Darija · Pack BTP & Marchés publics
- **Destination:** `https://mosaid.ma/pack-btp/ar.html?utm_source=meta&utm_medium=paid&utm_campaign=pack_btp_v1&utm_content=ar_pack`
- **Creative:** Existing `promo-07-marches-publics.mp4` / Arabic banner carousel.
- **Primary text:**
  > خدام فالبناء أو كتشارك فالصفقات العمومية فالمغرب؟
  > حمّل مجاناً **باك 5 ملفات Excel جاهزة** + 4 حاسبات مباشرة:
  > ✓ جدول الأثمان BPDE ولائحة وثائق الملف الإداري (مرسوم 2-22-431)
  > ✓ كشف المنجزات الشهري (Attachement) والقياس (Métré)
  > ✓ الكشف المؤقت مع حساب الاقتطاع الضماني 10% بسقف 7%
  > ✓ مراجعة الأثمان (مؤشر BAT6) وورقة حضور العمال
- **Headline:** `باك مجاني: 5 ملفات Excel للصفقات والبناء`
- **CTA button:** `تحميل` (`Download`)

### Ad Set 4 — Click-to-WhatsApp (FR + Darija, 0 Brevo quota)
- **Objective:** Engagement / Click-to-WhatsApp → Mosaid WhatsApp Business (`+212 6 60 90 41 66`).
- **Pre-filled greeting message:** `PACK BTP` (FR ad) or `باك BTP` (AR ad).
- **Instant bot behavior:** Inside Meta's free 24-hour customer service window, Mosaid's sales bot replies immediately with the Pack download link (`https://mosaid.ma/pack-btp/merci/?src=wa`), top 2 calculators, and interactive buttons (`Essai 7j · Marchés`, `Voir les tarifs`, `Demander une démo`).

---

## 3. Brevo 3-Email Welcome Sequence (List: Pack BTP)

| Delay | Subject (FR) | Value & CTA |
|---|---|---|
| **J+0** (DOI confirmation) | *Confirmez votre e-mail pour télécharger le Pack Marchés publics & BTP* | Clicking confirms opt-in and lands directly on `/pack-btp/merci/` with the ZIP + 4 calculators. |
| **J+2** | *3 erreurs de BPDE qui font écarter une offre (Décret 2-22-431)* | Short practical checklist + links to `/articles/bordereau-prix-offre-financiere.html` & `/outils/simulateur-prix-reference-marches-publics.html`. |
| **J+5** | *Attachement, décompte et intérêts moratoires (60 jours) : suivez chaque marché au dirham près* | Links to `/articles/interets-moratoires-delai-paiement-marche-public.html` & `/logiciel-marches-publics-maroc.html`. |
| **J+7** | *Testez Mosaid Marchés sur un vrai dossier pendant 7 jours (gratuit, sans carte)* | Clear CTA to `/inscription/?formule=marches&source=email-pack-btp&utm_source=brevo&utm_medium=email&utm_campaign=pack_btp_v1` (7-day trial, 200 Crédits IA, unlimited users on Marchés). |

---

## 4. First-Party Attribution & Weekly Measurement (Zero PII)

Run the aggregate attribution command via `ops` (prints counts only, never an email, name, or phone):

```bash
deploy/mosaid.sh funnel-attribution --days 30
```

Track weekly in a simple sheet:
- **Ad spend (DH)** per ad set
- **Email leads (`offer='pack-btp'`)** + **WhatsApp `PACK BTP` replies** → Cost per Lead (CPL)
- **Trial signups (`self_signups` where `source` or `utm_campaign` matches `pack_btp`)** → Lead-to-Trial % & Cost per Trial
- **Paid conversions** (`Marchés` 1 600 DH HT/mo or `Pro` 799 DH HT/mo) → CAC vs. first-month / annual LTV.
