// Client-side calculators for mosaid.ma/outils/.
// Pure browser JS, zero cookies, zero external requests, strict CSP compatible.
(function () {
  'use strict';

  const nf = new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nf0 = new Intl.NumberFormat('fr-MA', { maximumFractionDigits: 0 });
  const fmt = (n) => `${nf.format(Number.isFinite(n) ? n : 0)} DH`;
  const pct = (n) => `${nf.format(Number.isFinite(n) ? n : 0)} %`;
  const num = (el) => {
    if (!el) return 0;
    const v = parseFloat(String(el.value).replace(/\s+/g, '').replace(',', '.'));
    return Number.isFinite(v) ? v : 0;
  };
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // =========================================================================
  // 1. SIMULATEUR DE PRIX DE RÉFÉRENCE (Décret n° 2-22-431)
  // =========================================================================
  const elPrixRef = document.getElementById('calc-prix-ref');
  if (elPrixRef) {
    const typeEl = document.getElementById('pr-type');
    const estEl = document.getElementById('pr-est');
    const mineEl = document.getElementById('pr-mine');
    const bidsEl = document.getElementById('pr-bids');
    const outEl = document.getElementById('pr-out');

    const parseBids = (raw) =>
      String(raw)
        .split(/[\n,;]+/)
        .map((s) => parseFloat(s.replace(/\s+/g, '').replace(',', '.')))
        .filter((v) => Number.isFinite(v) && v > 0);

    const run = () => {
      const E = num(estEl);
      const lowPct = typeEl.value === 'travaux' ? 0.2 : 0.25;
      const highPct = 0.2;
      if (E <= 0) {
        outEl.innerHTML = '<p class="calc__status calc__status--warn">Saisissez une estimation du maître d’ouvrage supérieure à 0 DH.</p>';
        return;
      }
      const minOk = E * (1 - lowPct);
      const maxOk = E * (1 + highPct);
      const mine = num(mineEl);
      const competitors = parseBids(bidsEl.value).map((v, i) => ({ label: `Concurrent ${i + 1}`, val: v, isMine: false }));
      const all = mine > 0 ? [{ label: 'Votre offre', val: mine, isMine: true }, ...competitors] : competitors;

      const classified = all.map((b) => {
        const diffPct = ((b.val - E) / E) * 100;
        let status = 'ok';
        let statusText = 'Recevable';
        if (b.val > maxOk) {
          status = 'bad';
          statusText = 'Excessive (> +20 %)';
        } else if (b.val < minOk) {
          status = 'bad';
          statusText = `Anormalement basse (< -${Math.round(lowPct * 100)} %)`;
        }
        return { ...b, diffPct, status, statusText };
      });

      const ok = classified.filter((b) => b.status === 'ok');
      const M = ok.length ? ok.reduce((s, b) => s + b.val, 0) / ok.length : 0;
      const P = ok.length ? (E + M) / 2 : 0;

      // Rank admissible bids: closest below P first, then closest above P
      const below = ok.filter((b) => b.val <= P).sort((a, b) => b.val - a.val);
      const above = ok.filter((b) => b.val > P).sort((a, b) => a.val - b.val);
      const ranked = [...below, ...above];
      const winner = ranked[0] || null;

      // Optimal bid estimate if user entered competitor bids (ignoring own bid)
      const compOk = competitors.filter((b) => b.val >= minOk && b.val <= maxOk);
      let idealHint = '';
      if (compOk.length > 0) {
        // Solve for x <= P(x): x <= (E + (sumComp + x)/(n+1)) / 2  =>  x*(2n+1)/(2n+2) <= (E + sumComp/(n+1))/2
        const n = compOk.length;
        const sumComp = compOk.reduce((s, b) => s + b.val, 0);
        const xMax = ((E * (n + 1) + sumComp) / (2 * n + 1));
        const clamped = Math.min(maxOk, Math.max(minOk, xMax));
        const belowComp = compOk.filter((b) => b.val < clamped).sort((a, b) => b.val - a.val)[0];
        const floorWin = belowComp ? belowComp.val + 1 : minOk;
        idealHint = `<div class="calc__status calc__status--ok"><strong>Fenêtre gagnante estimée :</strong> entre <strong>${fmt(floorWin)}</strong> et <strong>${fmt(clamped)}</strong> (offre immédiatement inférieure au prix de référence recalculé avec votre participation).</div>`;
      }

      const rows = classified
        .map((b) => {
          const rankIdx = ranked.indexOf(b);
          const rankLabel = rankIdx === 0 ? '1er (attributaire)' : rankIdx > 0 ? `${rankIdx + 1}e` : 'Écartée';
          const badgeCls = rankIdx === 0 ? 'calc__badge--ok' : b.status === 'ok' ? 'calc__badge--warn' : 'calc__badge--bad';
          return `<tr>
            <td>${b.isMine ? '<strong>Votre offre</strong>' : esc(b.label)}</td>
            <td class="num">${fmt(b.val)}</td>
            <td class="num">${b.diffPct >= 0 ? '+' : ''}${pct(b.diffPct)}</td>
            <td><span class="calc__badge ${badgeCls}">${esc(b.status === 'ok' ? rankLabel : b.statusText)}</span></td>
          </tr>`;
        })
        .join('');

      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Plancher recevable (-${Math.round(lowPct * 100)} %)</span><span class="calc__kpi-val">${fmt(minOk)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Plafond recevable (+20 %)</span><span class="calc__kpi-val">${fmt(maxOk)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Moyenne offres retenues (M)</span><span class="calc__kpi-val">${ok.length ? fmt(M) : '—'}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Prix de référence (P)</span><span class="calc__kpi-val">${ok.length ? fmt(P) : '—'}</span></div>
        </div>
        ${winner ? `<p class="calc__status calc__status--ok"><strong>Offre mieux-disante :</strong> ${esc(winner.label)} à <strong>${fmt(winner.val)}</strong> (${winner.val <= P ? 'la plus proche sous P' : 'la plus proche au-dessus de P'}).</p>` : '<p class="calc__status calc__status--warn">Aucune offre recevable dans la fourchette réglementaire.</p>'}
        ${idealHint}
        ${rows ? `<div class="calc__table-wrap"><table class="calc__table"><thead><tr><th>Concurrent</th><th class="num">Offre TTC</th><th class="num">Écart / Estimation</th><th>Statut / Rang</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
      `;
    };

    [typeEl, estEl, mineEl, bidsEl].forEach((el) => el.addEventListener('input', run));
    run();
  }

  // =========================================================================
  // 2. CALCULATEUR DE RETENUE DE GARANTIE (7 % CCAG-T) & DÉCOMPTES BTP
  // =========================================================================
  const elRg = document.getElementById('calc-rg');
  if (elRg) {
    const marcheEl = document.getElementById('rg-marche');
    const tauxEl = document.getElementById('rg-taux');
    const plafondEl = document.getElementById('rg-plafond');
    const tvaEl = document.getElementById('rg-tva');
    const rowsWrap = document.getElementById('rg-rows');
    const addBtn = document.getElementById('rg-add');
    const outEl = document.getElementById('rg-out');

    const getPeriods = () =>
      [...rowsWrap.querySelectorAll('input[data-rg-row]')].map((inp, i) => ({
        idx: i + 1,
        ht: Math.max(0, num(inp)),
      }));

    const run = () => {
      const marcheTtc = Math.max(0, num(marcheEl));
      const taux = Math.max(0, num(tauxEl)) / 100;
      const plafondPct = Math.max(0, num(plafondEl)) / 100;
      const tvaRate = Math.max(0, num(tvaEl)) / 100;
      const plafondDh = marcheTtc * plafondPct;

      let cumTtc = 0;
      let cumRg = 0;
      let totalNet = 0;
      const periods = getPeriods();

      const trs = periods
        .map((p) => {
          const ttc = p.ht * (1 + tvaRate);
          cumTtc += ttc;
          const rgBrute = ttc * taux;
          const restePlafond = Math.max(0, plafondDh - cumRg);
          const rgPrelevee = Math.min(rgBrute, restePlafond);
          cumRg += rgPrelevee;
          const net = ttc - rgPrelevee;
          totalNet += net;
          const atteint = cumRg >= plafondDh && plafondDh > 0;
          return `<tr>
            <td>Décompte n° ${p.idx}</td>
            <td class="num">${fmt(p.ht)}</td>
            <td class="num">${fmt(ttc)}</td>
            <td class="num">${fmt(rgPrelevee)}</td>
            <td class="num">${fmt(cumRg)}</td>
            <td class="num"><strong>${fmt(net)}</strong></td>
            <td><span class="calc__badge ${atteint ? 'calc__badge--ok' : 'calc__badge--warn'}">${atteint ? 'Plafond atteint' : `Reste ${fmt(Math.max(0, plafondDh - cumRg))}`}</span></td>
          </tr>`;
        })
        .join('');

      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Plafond RG (${nf.format(plafondPct * 100)} %)</span><span class="calc__kpi-val">${fmt(plafondDh)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Travaux cumulés TTC</span><span class="calc__kpi-val">${fmt(cumTtc)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">RG retenue cumulée</span><span class="calc__kpi-val">${fmt(cumRg)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Total net à payer</span><span class="calc__kpi-val">${fmt(totalNet)}</span></div>
        </div>
        <div class="calc__table-wrap">
          <table class="calc__table">
            <thead><tr><th>Décompte</th><th class="num">Travaux HT</th><th class="num">Travaux TTC</th><th class="num">RG prélevée</th><th class="num">RG cumulée</th><th class="num">Net à payer</th><th>Statut plafond</th></tr></thead>
            <tbody>${trs}</tbody>
          </table>
        </div>
      `;
    };

    const addRow = (val = '') => {
      const idx = rowsWrap.querySelectorAll('.calc__row-inline').length + 1;
      const div = document.createElement('div');
      div.className = 'calc__row-inline';
      div.innerHTML = `<label class="sr-only" for="rg-r-${idx}">Décompte ${idx} HT</label><input id="rg-r-${idx}" type="number" min="0" step="100" data-rg-row value="${val}" placeholder="Montant HT du décompte ${idx}"><button type="button" class="calc__remove" aria-label="Supprimer ce décompte">×</button>`;
      div.querySelector('input').addEventListener('input', run);
      div.querySelector('button').addEventListener('click', () => {
        if (rowsWrap.querySelectorAll('.calc__row-inline').length > 1) {
          div.remove();
          run();
        }
      });
      rowsWrap.appendChild(div);
      run();
    };

    addBtn.addEventListener('click', () => addRow('250000'));
    [marcheEl, tauxEl, plafondEl, tvaEl].forEach((el) => el.addEventListener('input', run));
    rowsWrap.querySelectorAll('input').forEach((el) => el.addEventListener('input', run));
    rowsWrap.querySelectorAll('button.calc__remove').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (rowsWrap.querySelectorAll('.calc__row-inline').length > 1) {
          btn.closest('.calc__row-inline').remove();
          run();
        }
      });
    });
    run();
  }

  // =========================================================================
  // 3. SIMULATEUR SALAIRE NET / BRUT, CNSS, AMO, IR 2026 & COÛT EMPLOYEUR
  // =========================================================================
  const elSal = document.getElementById('calc-salaire');
  if (elSal) {
    const modeBtns = [...elSal.querySelectorAll('[data-sal-mode]')];
    const montantLbl = document.getElementById('sal-montant-lbl');
    const montantEl = document.getElementById('sal-montant');
    const ancEl = document.getElementById('sal-anc');
    const primesEl = document.getElementById('sal-primes');
    const exoEl = document.getElementById('sal-exo');
    const persEl = document.getElementById('sal-pers');
    const cimrEl = document.getElementById('sal-cimr');
    const outEl = document.getElementById('sal-out');

    let mode = 'brut';

    // Exact 2026 Moroccan payroll engine (matches docs/reviews/payroll-rates-check-2026-11-30.md)
    const computeFromBase = (salaireBase, ancPct, primesImp, indExo, dependants, cimrPct) => {
      const primeAnc = salaireBase * ancPct;
      const brutGlobal = salaireBase + primeAnc + primesImp + indExo;
      const sbi = salaireBase + primeAnc + primesImp; // Salaire brut imposable

      const cnssSal = Math.min(sbi, 6000) * 0.0448;
      const amoSal = sbi * 0.0226;
      const cimrSal = sbi * cimrPct;

      // Frais professionnels 2026: 35 % si SBI annuel <= 78 000 DH (6 500 DH/mois), sinon 25 %, plafond 35 000/an (2 916.67/mois)
      const fpRate = sbi * 12 <= 78000 ? 0.35 : 0.25;
      const fp = Math.min(sbi * fpRate, 35000 / 12);

      const sni = Math.max(0, sbi - cnssSal - amoSal - cimrSal - fp);
      const sniAnnuel = sni * 12;

      // Barème IR 2026 annuel
      let irBrutAnnuel = 0;
      if (sniAnnuel <= 40000) irBrutAnnuel = 0;
      else if (sniAnnuel <= 60000) irBrutAnnuel = sniAnnuel * 0.1 - 4000;
      else if (sniAnnuel <= 80000) irBrutAnnuel = sniAnnuel * 0.2 - 10000;
      else if (sniAnnuel <= 100000) irBrutAnnuel = sniAnnuel * 0.3 - 18000;
      else if (sniAnnuel <= 180000) irBrutAnnuel = sniAnnuel * 0.34 - 22000;
      else irBrutAnnuel = sniAnnuel * 0.37 - 27400;

      const dedFamAnnuel = Math.min(6, Math.max(0, dependants)) * 600;
      const irNet = Math.max(0, (irBrutAnnuel - dedFamAnnuel) / 12);
      const net = brutGlobal - cnssSal - amoSal - cimrSal - irNet;

      // Charges patronales 2026
      const cnssPat = Math.min(sbi, 6000) * 0.0898;
      const afPat = sbi * 0.064;
      const tfpPat = sbi * 0.016;
      const amoPat = sbi * 0.0411; // 2.26 % + 1.85 % solidarité
      const cimrPat = sbi * (cimrPct * 1.3); // Part patronale usuelle (1.3x part salariale)
      const totalPat = cnssPat + afPat + tfpPat + amoPat + cimrPat;
      const coutEmployeur = brutGlobal + totalPat;

      return {
        salaireBase, primeAnc, primesImp, indExo, brutGlobal, sbi,
        cnssSal, amoSal, cimrSal, fp, sni, irNet, net,
        cnssPat, afPat, tfpPat, amoPat, cimrPat, totalPat, coutEmployeur,
      };
    };

    const solveBaseFromNet = (targetNet, ancPct, primesImp, indExo, dependants, cimrPct) => {
      let lo = 0;
      let hi = Math.max(targetNet * 2.5, 50000);
      for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) / 2;
        const r = computeFromBase(mid, ancPct, primesImp, indExo, dependants, cimrPct);
        if (r.net < targetNet) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    };

    const run = () => {
      const m = Math.max(0, num(montantEl));
      const ancPct = num(ancEl) / 100;
      const primesImp = Math.max(0, num(primesEl));
      const indExo = Math.max(0, num(exoEl));
      const dependants = Math.min(6, Math.max(0, Math.floor(num(persEl))));
      const cimrPct = num(cimrEl) / 100;

      const base = mode === 'brut' ? m : solveBaseFromNet(m, ancPct, primesImp, indExo, dependants, cimrPct);
      const r = computeFromBase(base, ancPct, primesImp, indExo, dependants, cimrPct);

      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Salaire brut global</span><span class="calc__kpi-val">${fmt(r.brutGlobal)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Salaire net à payer</span><span class="calc__kpi-val">${fmt(r.net)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Retenues salariales + IR</span><span class="calc__kpi-val">${fmt(r.cnssSal + r.amoSal + r.cimrSal + r.irNet)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Coût total employeur</span><span class="calc__kpi-val">${fmt(r.coutEmployeur)}</span></div>
        </div>
        <div class="calc__table-wrap">
          <table class="calc__table">
            <thead><tr><th>Rubrique (mensuelle)</th><th class="num">Part salariale</th><th class="num">Part patronale</th></tr></thead>
            <tbody>
              <tr><td>Salaire de base</td><td class="num">${fmt(r.salaireBase)}</td><td class="num">—</td></tr>
              <tr><td>Prime d’ancienneté (${Math.round(ancPct * 100)} %)</td><td class="num">${fmt(r.primeAnc)}</td><td class="num">—</td></tr>
              <tr><td>Primes imposables / Indemnités exonérées</td><td class="num">${fmt(r.primesImp)} / ${fmt(r.indExo)}</td><td class="num">—</td></tr>
              <tr><td>CNSS plafonnée (6 000 DH — 4,48 % / 8,98 %)</td><td class="num">-${fmt(r.cnssSal)}</td><td class="num">${fmt(r.cnssPat)}</td></tr>
              <tr><td>Allocations familiales (6,40 %) + TFP (1,60 %)</td><td class="num">—</td><td class="num">${fmt(r.afPat + r.tfpPat)}</td></tr>
              <tr><td>AMO (2,26 % sal. / 4,11 % pat. dont solidarité)</td><td class="num">-${fmt(r.amoSal)}</td><td class="num">${fmt(r.amoPat)}</td></tr>
              ${cimrPct > 0 ? `<tr><td>CIMR (${nf.format(cimrPct * 100)} % sal. / ${nf.format(cimrPct * 130)} % pat.)</td><td class="num">-${fmt(r.cimrSal)}</td><td class="num">${fmt(r.cimrPat)}</td></tr>` : ''}
              <tr><td>Frais professionnels déduits (IR)</td><td class="num">${fmt(r.fp)}</td><td class="num">—</td></tr>
              <tr><td>Impôt sur le revenu (IR 2026, ${dependants} pers. à charge)</td><td class="num">-${fmt(r.irNet)}</td><td class="num">—</td></tr>
              <tr><td><strong>Total net / Coût total employeur</strong></td><td class="num"><strong>${fmt(r.net)}</strong></td><td class="num"><strong>${fmt(r.coutEmployeur)}</strong></td></tr>
            </tbody>
          </table>
        </div>
      `;
    };

    modeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.salMode;
        modeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        montantLbl.textContent = mode === 'brut' ? 'Salaire de base brut mensuel (DH)' : 'Salaire net mensuel souhaité (DH)';
        run();
      });
    });

    [montantEl, ancEl, primesEl, exoEl, persEl, cimrEl].forEach((el) => el.addEventListener('input', run));
    run();
  }

  // =========================================================================
  // 4. CALCULATEUR D'AMENDES LOI 69-21 (DÉLAIS DE PAIEMENT) & SIMPL
  // =========================================================================
  const elLoi = document.getElementById('calc-loi6921');
  if (elLoi) {
    const ttcEl = document.getElementById('l69-ttc');
    const emitEl = document.getElementById('l69-emit');
    const delaiEl = document.getElementById('l69-delai');
    const payEl = document.getElementById('l69-pay');
    const bamEl = document.getElementById('l69-bam');
    const outEl = document.getElementById('l69-out');

    const nextSimplDate = (d) => {
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth(); // 0..11
      if (m <= 2) return `30 avril ${y} (T1 ${y})`;
      if (m <= 5) return `31 juillet ${y} (T2 ${y})`;
      if (m <= 8) return `31 octobre ${y} (T3 ${y})`;
      return `31 janvier ${y + 1} (T4 ${y})`;
    };

    const fmtDate = (d) =>
      new Intl.DateTimeFormat('fr-MA', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(d);

    const run = () => {
      const ttc = Math.max(0, num(ttcEl));
      const delai = Math.min(120, Math.max(1, Math.floor(num(delaiEl))));
      const bam = Math.max(0, num(bamEl));
      if (!emitEl.value || !payEl.value) return;

      const emit = new Date(`${emitEl.value}T00:00:00Z`);
      const pay = new Date(`${payEl.value}T00:00:00Z`);
      const due = new Date(emit.getTime() + delai * 86400000);
      const diffDays = Math.floor((pay.getTime() - due.getTime()) / 86400000);

      if (diffDays <= 0) {
        outEl.innerHTML = `
          <div class="calc__kpis">
            <div class="calc__kpi"><span class="calc__kpi-label">Date d’échéance</span><span class="calc__kpi-val">${fmtDate(due)}</span></div>
            <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Amende Loi 69-21</span><span class="calc__kpi-val">0,00 DH</span></div>
          </div>
          <p class="calc__status calc__status--ok">Facture réglée dans le délai autorisé (${delai} jours). Aucune amende pécuniaire n’est due.</p>
        `;
        return;
      }

      // Tout mois de retard entamé compte pour un mois entier
      const monthsStarted = Math.ceil(diffDays / 30);
      const totalRatePct = bam + (monthsStarted - 1) * 0.85;
      const fine = (ttc * totalRatePct) / 100;

      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Date d’échéance (${delai} j)</span><span class="calc__kpi-val">${fmtDate(due)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Retard constaté</span><span class="calc__kpi-val">${nf0.format(diffDays)} j (${monthsStarted} mois)</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Taux cumulé</span><span class="calc__kpi-val">${pct(totalRatePct)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Amende due au Trésor</span><span class="calc__kpi-val">${fmt(fine)}</span></div>
        </div>
        <p class="calc__status calc__status--warn"><strong>Déclaration SIMPL :</strong> à déclarer au plus tard le <strong>${nextSimplDate(pay)}</strong> (entreprises réalisant plus de 2 MDH de CA HT). Taux appliqué : ${pct(bam)} pour le 1er mois + ${monthsStarted - 1} × 0,85 %.</p>
      `;
    };

    [ttcEl, emitEl, delaiEl, payEl, bamEl].forEach((el) => el.addEventListener('input', run));
    run();
  }

  // =========================================================================
  // 5. CALCULATEUR DE DEVIS BTP / ATELIER & MARGE NETTE
  // =========================================================================
  const elDevis = document.getElementById('calc-devis');
  if (elDevis) {
    const matEl = document.getElementById('dv-mat');
    const chutesEl = document.getElementById('dv-chutes');
    const heuresEl = document.getElementById('dv-heures');
    const tauxHEl = document.getElementById('dv-tauxh');
    const fraisChEl = document.getElementById('dv-fraisch');
    const fgEl = document.getElementById('dv-fg');
    const margeEl = document.getElementById('dv-marge');
    const tvaEl = document.getElementById('dv-tva');
    const outEl = document.getElementById('dv-out');

    const run = () => {
      const mat = Math.max(0, num(matEl));
      const chutesPct = Math.max(0, num(chutesEl)) / 100;
      const heures = Math.max(0, num(heuresEl));
      const tauxH = Math.max(0, num(tauxHEl));
      const fraisCh = Math.max(0, num(fraisChEl));
      const fgPct = Math.max(0, num(fgEl)) / 100;
      const margePct = Math.max(0, num(margeEl)) / 100;
      const tvaPct = Math.max(0, num(tvaEl)) / 100;

      const matAvecChutes = mat * (1 + chutesPct);
      const mo = heures * tauxH;
      const debourseSec = matAvecChutes + mo + fraisCh;
      const fraisGen = debourseSec * fgPct;
      const prixRevient = debourseSec + fraisGen;
      const benefice = prixRevient * margePct;
      const pvHt = prixRevient + benefice;
      const tva = pvHt * tvaPct;
      const pvTtc = pvHt + tva;
      const tauxMarque = pvHt > 0 ? (benefice / pvHt) * 100 : 0;
      const coef = debourseSec > 0 ? pvHt / debourseSec : 0;

      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Déboursé sec</span><span class="calc__kpi-val">${fmt(debourseSec)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Prix de revient complet</span><span class="calc__kpi-val">${fmt(prixRevient)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Prix de vente HT</span><span class="calc__kpi-val">${fmt(pvHt)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Prix de vente TTC</span><span class="calc__kpi-val">${fmt(pvTtc)}</span></div>
        </div>
        <div class="calc__table-wrap">
          <table class="calc__table">
            <thead><tr><th>Poste</th><th class="num">Montant / Ratio</th></tr></thead>
            <tbody>
              <tr><td>Matières premières + chutes (${nf.format(chutesPct * 100)} %)</td><td class="num">${fmt(matAvecChutes)}</td></tr>
              <tr><td>Main-d’œuvre (${nf.format(heures)} h × ${fmt(tauxH)})</td><td class="num">${fmt(mo)}</td></tr>
              <tr><td>Frais de chantier / sous-traitance</td><td class="num">${fmt(fraisCh)}</td></tr>
              <tr><td>Frais généraux (${nf.format(fgPct * 100)} %)</td><td class="num">${fmt(fraisGen)}</td></tr>
              <tr><td>Marge nette en dirhams (Taux de marge : ${pct(margePct * 100)})</td><td class="num"><strong>${fmt(benefice)}</strong></td></tr>
              <tr><td>Taux de marque (Marge / PV HT) · Coefficient de vente</td><td class="num">${pct(tauxMarque)} · ×${nf.format(coef)}</td></tr>
              <tr><td>TVA (${Math.round(tvaPct * 100)} %)</td><td class="num">${fmt(tva)}</td></tr>
            </tbody>
          </table>
        </div>
      `;
    };

    [matEl, chutesEl, heuresEl, tauxHEl, fraisChEl, fgEl, margeEl, tvaEl].forEach((el) => el.addEventListener('input', run));
    run();
  }

  // =========================================================================
  // 6. MONTANT EN LETTRES (FR / AR) + VÉRIFICATEUR ICE 15 CHIFFRES + TVA
  // =========================================================================
  const elKit = document.getElementById('calc-kit');
  if (elKit) {
    // --- 6a. French number to words ---
    const FR_U = ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
    const FR_T = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'];

    const frUnder100 = (n) => {
      if (n < 20) return FR_U[n];
      const t = Math.floor(n / 10);
      const u = n % 10;
      if (t === 7 || t === 9) {
        const rem = 10 + u;
        return `${FR_T[t]}${t === 7 && u === 1 ? ' et ' : '-'}${FR_U[rem]}`;
      }
      if (t === 8) return u === 0 ? 'quatre-vingts' : `quatre-vingt-${FR_U[u]}`;
      if (u === 0) return FR_T[t];
      if (u === 1) return `${FR_T[t]} et un`;
      return `${FR_T[t]}-${FR_U[u]}`;
    };

    const frUnder1000 = (n) => {
      if (n < 100) return frUnder100(n);
      const h = Math.floor(n / 100);
      const r = n % 100;
      const head = h === 1 ? 'cent' : `${FR_U[h]} cent${r === 0 ? 's' : ''}`;
      return r === 0 ? head : `${head} ${frUnder100(r)}`;
    };

    const frInt = (n) => {
      if (n === 0) return 'zéro';
      const parts = [];
      const bil = Math.floor(n / 1e9);
      const mil = Math.floor((n % 1e9) / 1e6);
      const tho = Math.floor((n % 1e6) / 1e3);
      const rem = n % 1e3;
      if (bil) parts.push(`${frUnder1000(bil)} milliard${bil > 1 ? 's' : ''}`);
      if (mil) parts.push(`${frUnder1000(mil)} million${mil > 1 ? 's' : ''}`);
      if (tho) parts.push(tho === 1 ? 'mille' : `${frUnder1000(tho).replace(/s$/, '')} mille`);
      if (rem) parts.push(frUnder1000(rem));
      return parts.join(' ');
    };

    const toFrenchDirhams = (amount) => {
      const whole = Math.floor(amount);
      const cents = Math.round((amount - whole) * 100);
      const dWord = whole > 1 ? 'dirhams' : 'dirham';
      let res = `${frInt(whole)} ${dWord}`;
      if (cents > 0) res += ` et ${frInt(cents)} centime${cents > 1 ? 's' : ''}`;
      return res.charAt(0).toUpperCase() + res.slice(1);
    };

    // --- 6b. Arabic number to words (Moroccan cheque/invoice style) ---
    const AR_U = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
    const AR_T = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
    const AR_H = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];

    const arUnder100 = (n) => {
      if (n < 20) return AR_U[n];
      const u = n % 10;
      const t = Math.floor(n / 10);
      return u === 0 ? AR_T[t] : `${AR_U[u]} و${AR_T[t]}`;
    };

    const arUnder1000 = (n) => {
      if (n < 100) return arUnder100(n);
      const h = Math.floor(n / 100);
      const r = n % 100;
      return r === 0 ? AR_H[h] : `${AR_H[h]} و${arUnder100(r)}`;
    };

    const arScale = (n, sing, dual, plur, acc) => {
      if (n === 1) return sing;
      if (n === 2) return dual;
      if (n >= 3 && n <= 10) return `${arUnder1000(n)} ${plur}`;
      return `${arUnder1000(n)} ${acc}`;
    };

    const arInt = (n) => {
      if (n === 0) return 'صفر';
      const parts = [];
      const bil = Math.floor(n / 1e9);
      const mil = Math.floor((n % 1e9) / 1e6);
      const tho = Math.floor((n % 1e6) / 1e3);
      const rem = n % 1e3;
      if (bil) parts.push(arScale(bil, 'مليار', 'ملياران', 'مليارات', 'مليار'));
      if (mil) parts.push(arScale(mil, 'مليون', 'مليونان', 'ملايين', 'مليون'));
      if (tho) parts.push(arScale(tho, 'ألف', 'ألفان', 'آلاف', 'ألف'));
      if (rem) parts.push(arUnder1000(rem));
      return parts.join(' و');
    };

    const arUnit = (n, sing, dual, plur, acc) => {
      if (n === 0) return plur;
      if (n === 1) return sing;
      if (n === 2) return dual;
      const m100 = n % 100;
      if (m100 >= 3 && m100 <= 10) return plur;
      return acc;
    };

    const toArabicDirhams = (amount) => {
      const whole = Math.floor(amount);
      const cents = Math.round((amount - whole) * 100);
      let res = `${arInt(whole)} ${arUnit(whole, 'درهم', 'درهمان', 'دراهم', 'درهماً')}`;
      if (cents > 0) {
        res += ` و${arInt(cents)} ${arUnit(cents, 'سنتيم', 'سنتيمان', 'سنتيمات', 'سنتيماً')}`;
      }
      return res;
    };

    const amtEl = document.getElementById('kit-amt');
    const frOut = document.getElementById('kit-fr');
    const arOut = document.getElementById('kit-ar');
    const runWords = () => {
      const val = Math.min(999999999999.99, Math.max(0, num(amtEl)));
      frOut.textContent = toFrenchDirhams(val);
      arOut.textContent = toArabicDirhams(val);
    };
    amtEl.addEventListener('input', runWords);
    runWords();

    elKit.querySelectorAll('[data-copy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.dataset.copy);
        if (!target || !navigator.clipboard) return;
        navigator.clipboard.writeText(target.textContent || '').then(() => {
          const prev = btn.textContent;
          btn.textContent = 'Copié';
          setTimeout(() => { btn.textContent = prev; }, 1400);
        });
      });
    });

    // --- 6c. ICE 15-digit validator (Modulo 97) ---
    const iceEl = document.getElementById('kit-ice');
    const iceOut = document.getElementById('kit-ice-out');
    const runIce = () => {
      const raw = String(iceEl.value).replace(/[\s.-]+/g, '');
      if (!raw) {
        iceOut.innerHTML = '<p class="calc__hint">Saisissez un numéro ICE à 15 chiffres pour vérifier sa structure et sa clé Modulo 97.</p>';
        return;
      }
      if (!/^\d{15}$/.test(raw)) {
        const countLbl = raw.length === 1 ? '1 caractère saisi' : `${raw.length} caractères saisis`;
        iceOut.innerHTML = `<p class="calc__status calc__status--bad">Format invalide : ${countLbl}. Un ICE marocain comporte exactement <strong>15 chiffres</strong>.</p>`;
        return;
      }
      const entreprise = raw.slice(0, 9);
      const etab = raw.slice(9, 13);
      const cle = raw.slice(13, 15);
      const expected = String(97n - ((BigInt(raw.slice(0, 13)) * 100n) % 97n)).padStart(2, '0');
      const ok = cle === expected;
      iceOut.innerHTML = ok
        ? `<p class="calc__status calc__status--ok"><strong>ICE valide (clé Modulo 97 correcte : ${cle}).</strong> Racine entreprise : <code>${entreprise}</code> · Établissement : <code>${etab}</code> (${etab === '0000' ? 'siège social' : 'succursale'}).</p>`
        : `<p class="calc__status calc__status--warn"><strong>Clé Modulo 97 non concordante :</strong> clé saisie <code>${cle}</code>, clé attendue <code>${expected}</code>. Vérifiez une éventuelle faute de frappe (certains anciens ICE restent toutefois valides sur ice.gov.ma).</p>`;
    };
    iceEl.addEventListener('input', runIce);
    runIce();

    // --- 6d. Calculateur TVA Maroc (HT <-> TTC) ---
    const tvaModeEl = document.getElementById('kit-tva-mode');
    const tvaAmtEl = document.getElementById('kit-tva-amt');
    const tvaRateEl = document.getElementById('kit-tva-rate');
    const tvaOut = document.getElementById('kit-tva-out');
    const runTva = () => {
      const v = Math.max(0, num(tvaAmtEl));
      const r = Math.max(0, num(tvaRateEl)) / 100;
      const ht = tvaModeEl.value === 'ht' ? v : v / (1 + r);
      const tva = ht * r;
      const ttc = ht + tva;
      tvaOut.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Montant HT</span><span class="calc__kpi-val">${fmt(ht)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">TVA (${Math.round(r * 100)} %)</span><span class="calc__kpi-val">${fmt(tva)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Montant TTC</span><span class="calc__kpi-val">${fmt(ttc)}</span></div>
        </div>
      `;
    };
    [tvaModeEl, tvaAmtEl, tvaRateEl].forEach((el) => el.addEventListener('input', runTva));
    runTva();
  }
})();
