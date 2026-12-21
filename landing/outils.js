// Client-side calculators for mosaid.ma/outils/.
// Pure browser JS, zero cookies, zero external requests, strict CSP compatible.
(function () {
  'use strict';

  const W = window.MosaidWords;
  const nf = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
  const fmt = (n) => `${nf.format(Number.isFinite(n) ? n : 0)} DH`;
  const pct = (n) => `${nf.format(Number.isFinite(n) ? n : 0)} %`;
  const num = (el) => {
    if (!el) return 0;
    const v = W.parseFrNumber(el.value);
    return Number.isFinite(v) ? v : 0;
  };
  // Money tools work in integer centimes (BigInt), rounded once half up per displayed line; totals are sums of the
  // displayed lines. cents/bp read the typed text exactly; dh turns centimes into the number the formatter shows.
  const cents = (el) => (el ? W.toCents(el.value) : 0n);
  const bp = (el) => (el ? W.toBp(el.value) : 0n);
  const dh = (c) => Number(c) / 100;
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

    const parseBids = W.parseBids;

    const run = () => {
      const E = num(estEl);
      // The "closest below the reference price" ranking is only applied to works (travaux).
      const works = typeEl.value === 'travaux';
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
      const ranked = works ? [...below, ...above] : [];
      const winner = works ? ranked[0] || null : null;

      // Optimal bid estimate if user entered competitor bids (ignoring own bid)
      const compOk = competitors.filter((b) => b.val >= minOk && b.val <= maxOk);
      let idealHint = '';
      if (works && compOk.length > 0) {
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
          const rankLabel = !works ? 'Recevable' : rankIdx === 0 ? '1er (attributaire)' : rankIdx > 0 ? `${rankIdx + 1}e` : 'Écartée';
          const badgeCls = !works ? (b.status === 'ok' ? 'calc__badge--ok' : 'calc__badge--bad') : rankIdx === 0 ? 'calc__badge--ok' : b.status === 'ok' ? 'calc__badge--warn' : 'calc__badge--bad';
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
          ${works ? `<div class="calc__kpi"><span class="calc__kpi-label">Moyenne offres retenues (M)</span><span class="calc__kpi-val">${ok.length ? fmt(M) : '—'}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Prix de référence (P)</span><span class="calc__kpi-val">${ok.length ? fmt(P) : '—'}</span></div>` : ''}
        </div>
        ${!works ? '<p class="calc__status calc__status--warn">Pour les fournitures et services, ce simulateur compare seulement chaque offre à l’estimation, sans classement : règle à vérifier selon le décret 2-22-431.</p>' : winner ? `<p class="calc__status calc__status--ok"><strong>Offre mieux-disante :</strong> ${esc(winner.label)} à <strong>${fmt(winner.val)}</strong> (${winner.val <= P ? 'la plus proche sous P' : 'la plus proche au-dessus de P'}).</p>` : '<p class="calc__status calc__status--warn">Aucune offre recevable dans la fourchette indiquée.</p>'}
        ${idealHint}
        ${rows ? `<div class="calc__table-wrap"><table class="calc__table"><thead><tr><th>Concurrent</th><th class="num">Offre TTC</th><th class="num">Écart / Estimation</th><th>${works ? 'Statut / Rang' : 'Statut'}</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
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
        ht: cents(inp),
      }));

    const run = () => {
      const marcheTtc = cents(marcheEl);
      const taux = bp(tauxEl);
      const plafondBp = bp(plafondEl);
      const tvaBp = bp(tvaEl);
      const plafond = W.pctOf(marcheTtc, plafondBp);

      let cumTtc = 0n;
      let cumRg = 0n;
      let totalNet = 0n;
      const periods = getPeriods();

      const trs = periods
        .map((p) => {
          // Every figure shown is rounded once; TTC = HT + displayed VAT, retention comes from the displayed TTC,
          // and every cumulative figure is the sum of the displayed lines.
          const ttc = p.ht + W.pctOf(p.ht, tvaBp);
          cumTtc += ttc;
          const rgBrute = W.pctOf(ttc, taux);
          const restePlafond = plafond > cumRg ? plafond - cumRg : 0n;
          const rgPrelevee = rgBrute < restePlafond ? rgBrute : restePlafond;
          cumRg += rgPrelevee;
          const net = ttc - rgPrelevee;
          totalNet += net;
          const atteint = cumRg >= plafond && plafond > 0n;
          return `<tr>
            <td>Décompte n° ${p.idx}</td>
            <td class="num">${fmt(dh(p.ht))}</td>
            <td class="num">${fmt(dh(ttc))}</td>
            <td class="num">${fmt(dh(rgPrelevee))}</td>
            <td class="num">${fmt(dh(cumRg))}</td>
            <td class="num"><strong>${fmt(dh(net))}</strong></td>
            <td><span class="calc__badge ${atteint ? 'calc__badge--ok' : 'calc__badge--warn'}">${atteint ? 'Plafond atteint' : `Reste ${fmt(dh(plafond > cumRg ? plafond - cumRg : 0n))}`}</span></td>
          </tr>`;
        })
        .join('');

      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Plafond RG (${nf.format(Number(plafondBp) / 100)} %)</span><span class="calc__kpi-val">${fmt(dh(plafond))}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Travaux cumulés TTC</span><span class="calc__kpi-val">${fmt(dh(cumTtc))}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">RG retenue cumulée</span><span class="calc__kpi-val">${fmt(dh(cumRg))}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Total net à payer</span><span class="calc__kpi-val">${fmt(dh(totalNet))}</span></div>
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
      div.innerHTML = `<label class="sr-only" for="rg-r-${idx}">Décompte ${idx} HT</label><input id="rg-r-${idx}" type="text" inputmode="decimal" autocomplete="off" data-rg-row value="${val}" placeholder="Montant HT du décompte ${idx}"><button type="button" class="calc__remove" aria-label="Supprimer ce décompte">×</button>`;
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
  // 3. SIMULATEUR SALAIRE NET / BRUT, CNSS, AMO, IR 2026 / 2027 & COÛT EMPLOYEUR
  // =========================================================================
  const elSal = document.getElementById('calc-salaire');
  if (elSal) {
    const modeBtns = [...elSal.querySelectorAll('[data-sal-mode]')];
    const montantLbl = document.getElementById('sal-montant-lbl');
    const montantEl = document.getElementById('sal-montant');
    const ancEl = document.getElementById('sal-anc');
    const primesEl = document.getElementById('sal-primes');
    const exoEl = document.getElementById('sal-exo');
    const anEl = document.getElementById('sal-annee');
    const persEl = document.getElementById('sal-pers');
    const cimrEl = document.getElementById('sal-cimr');
    const outEl = document.getElementById('sal-out');

    let mode = 'brut';

    // Income tax rules per payroll year, in centimes. 2026: docs/reviews/payroll-rates-check-2026-11-30.md.
    // 2027: loi de finances 2027 (no. 60-26), same rows as db/migrations/1586_payroll_lf2027.sql. Its barème is
    // written for 2027 only; CNSS and AMO rates are carried over from 2026.
    const IR = {
      2026: {
        fp: (sbi) => (sbi * 12n <= 7800000n ? 3500n : 2500n),
        bands: [[4000000n, 0n, 0n], [6000000n, 1000n, 400000n], [8000000n, 2000n, 1000000n],
          [10000000n, 3000n, 1800000n], [18000000n, 3400n, 2200000n], [null, 3700n, 2740000n]],
        parPersonne: 60000n,
      },
      2027: {
        fp: () => 4500n,
        bands: [[6000000n, 0n, 0n], [8000000n, 1000n, 600000n], [10000000n, 2000n, 1400000n],
          [18000000n, 3400n, 2800000n], [null, 3700n, 3340000n]],
        parPersonne: 70000n,
      },
    };
    // The year in force today is preselected (Morocco is on UTC); the other stays selectable.
    const enVigueur = Date.now() >= Date.UTC(2027, 0, 1) ? '2027' : '2026';
    if (anEl) anEl.value = enVigueur;
    const annee = () => Number(anEl ? anEl.value : enVigueur);

    // Exact Moroccan payroll engine.
    // Integer centimes (BigInt), each line rounded once half up; rates in basis points (4.48 % = 448). Totals are sums of
    // the displayed lines.
    const computeFromBase = (salaireBase, ancBp, primesImp, indExo, dependants, cimrBp) => {
      const regles = IR[annee()];
      const primeAnc = W.pctOf(salaireBase, ancBp);
      const brutGlobal = salaireBase + primeAnc + primesImp + indExo;
      const sbi = salaireBase + primeAnc + primesImp; // Salaire brut imposable

      const plafondCnss = sbi < 600000n ? sbi : 600000n;
      const cnssSal = W.pctOf(plafondCnss, 448n);
      const amoSal = W.pctOf(sbi, 226n);
      const cimrSal = W.pctOf(sbi, cimrBp);

      // Frais professionnels: 2026 35 % si SBI annuel <= 78 000 DH, sinon 25 % ; 2027 45 %. Plafond 35 000/an.
      const fpRaw = W.pctOf(sbi, regles.fp(sbi));
      const fpCap = W.divRound(3500000n, 12n);
      const fp = fpRaw < fpCap ? fpRaw : fpCap;

      const sniRaw = sbi - cnssSal - amoSal - cimrSal - fp;
      const sni = sniRaw > 0n ? sniRaw : 0n;
      const sniAnnuel = sni * 12n;

      // Barème IR annuel (centimes)
      const [, taux, deduction] = regles.bands.find(([max]) => max === null || sniAnnuel <= max);
      const irBrutAnnuel = W.pctOf(sniAnnuel, taux) - deduction;

      const dedFamAnnuel = BigInt(Math.min(6, Math.max(0, dependants))) * regles.parPersonne;
      const irAnnuelNet = irBrutAnnuel - dedFamAnnuel;
      const irNet = irAnnuelNet > 0n ? W.divRound(irAnnuelNet, 12n) : 0n;
      const net = brutGlobal - cnssSal - amoSal - cimrSal - irNet;

      // Charges patronales (mêmes taux en 2026 et 2027)
      const cnssPat = W.pctOf(plafondCnss, 898n);
      const afPat = W.pctOf(sbi, 640n);
      const tfpPat = W.pctOf(sbi, 160n);
      const amoPat = W.pctOf(sbi, 411n); // 2.26 % + 1.85 % solidarité
      // No CIMR employer share: it depends on the scheme and the contract, so it is not guessed here.
      const totalPat = cnssPat + afPat + tfpPat + amoPat;
      const coutEmployeur = brutGlobal + totalPat;

      return {
        salaireBase, primeAnc, primesImp, indExo, brutGlobal, sbi,
        cnssSal, amoSal, cimrSal, fp, sni, irNet, net,
        cnssPat, afPat, tfpPat, amoPat, totalPat, coutEmployeur,
      };
    };

    // Smallest base (in centimes) whose net reaches the wanted net.
    const solveBaseFromNet = (targetNet, ancBp, primesImp, indExo, dependants, cimrBp) => {
      let lo = 0n;
      let hi = targetNet * 5n / 2n > 5000000n ? targetNet * 5n / 2n : 5000000n;
      while (lo < hi) {
        const mid = (lo + hi) / 2n;
        if (computeFromBase(mid, ancBp, primesImp, indExo, dependants, cimrBp).net < targetNet) lo = mid + 1n;
        else hi = mid;
      }
      return lo;
    };

    const run = () => {
      const m = cents(montantEl);
      const ancBp = bp(ancEl);
      const primesImp = cents(primesEl);
      const indExo = cents(exoEl);
      const dependants = Math.min(6, Math.max(0, Math.floor(num(persEl))));
      const cimrBp = bp(cimrEl);
      const ancPct = Number(ancBp) / 10000;
      const cimrPct = Number(cimrBp) / 10000;

      const base = mode === 'brut' ? m : solveBaseFromNet(m, ancBp, primesImp, indExo, dependants, cimrBp);
      const raw = computeFromBase(base, ancBp, primesImp, indExo, dependants, cimrBp);
      const r = {};
      for (const k of Object.keys(raw)) r[k] = dh(raw[k]);
      r.retenues = dh(raw.cnssSal + raw.amoSal + raw.cimrSal + raw.irNet);
      r.afTfp = dh(raw.afPat + raw.tfpPat);

      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Salaire brut global</span><span class="calc__kpi-val">${fmt(r.brutGlobal)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Salaire net à payer</span><span class="calc__kpi-val">${fmt(r.net)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Retenues salariales + IR</span><span class="calc__kpi-val">${fmt(r.retenues)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Coût total employeur (hors CIMR patronale)</span><span class="calc__kpi-val">${fmt(r.coutEmployeur)}</span></div>
        </div>
        <div class="calc__table-wrap">
          <table class="calc__table">
            <thead><tr><th>Rubrique (mensuelle)</th><th class="num">Part salariale</th><th class="num">Part patronale</th></tr></thead>
            <tbody>
              <tr><td>Salaire de base</td><td class="num">${fmt(r.salaireBase)}</td><td class="num">—</td></tr>
              <tr><td>Prime d’ancienneté (${Math.round(ancPct * 100)} %)</td><td class="num">${fmt(r.primeAnc)}</td><td class="num">—</td></tr>
              <tr><td>Primes imposables / Indemnités exonérées</td><td class="num">${fmt(r.primesImp)} / ${fmt(r.indExo)}</td><td class="num">—</td></tr>
              <tr><td>CNSS plafonnée (6 000 DH — 4,48 % / 8,98 %)</td><td class="num">-${fmt(r.cnssSal)}</td><td class="num">${fmt(r.cnssPat)}</td></tr>
              <tr><td>Allocations familiales (6,40 %) + TFP (1,60 %)</td><td class="num">—</td><td class="num">${fmt(r.afTfp)}</td></tr>
              <tr><td>AMO (2,26 % sal. / 4,11 % pat. dont solidarité)</td><td class="num">-${fmt(r.amoSal)}</td><td class="num">${fmt(r.amoPat)}</td></tr>
              ${cimrPct > 0 ? `<tr><td>CIMR (${nf.format(cimrPct * 100)} % part salariale saisie ; part patronale non calculée)</td><td class="num">-${fmt(r.cimrSal)}</td><td class="num">—</td></tr>` : ''}
              <tr><td>Frais professionnels déduits (IR)</td><td class="num">${fmt(r.fp)}</td><td class="num">—</td></tr>
              <tr><td>Impôt sur le revenu (IR ${annee()}, ${dependants} pers. à charge)</td><td class="num">-${fmt(r.irNet)}</td><td class="num">—</td></tr>
              <tr><td><strong>Total net / Coût employeur (hors CIMR patronale)</strong></td><td class="num"><strong>${fmt(r.net)}</strong></td><td class="num"><strong>${fmt(r.coutEmployeur)}</strong></td></tr>
            </tbody>
          </table>
        </div>
      `;
    };

    if (anEl) anEl.addEventListener('input', run);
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
  // 4. CALCULATEUR D'AMENDES LOI 69-21 (DÉLAIS DE PAIEMENT), hypothèses modifiables
  // =========================================================================
  const elLoi = document.getElementById('calc-loi6921');
  if (elLoi) {
    const ttcEl = document.getElementById('l69-ttc');
    const emitEl = document.getElementById('l69-emit');
    const delaiEl = document.getElementById('l69-delai');
    const payEl = document.getElementById('l69-pay');
    const bamEl = document.getElementById('l69-bam');
    const majEl = document.getElementById('l69-maj');
    const outEl = document.getElementById('l69-out');

    const fmtDate = (d) =>
      new Intl.DateTimeFormat('fr-MA', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(d);

    const run = () => {
      const ttcC = cents(ttcEl);
      const delai = Math.min(120, Math.max(1, Math.floor(num(delaiEl))));
      const bam = Math.max(0, num(bamEl));
      const maj = Math.max(0, num(majEl));
      if (!emitEl.value || !payEl.value) {
        // A cleared date must not leave the previous estimate on screen.
        outEl.innerHTML = '<p class="calc__status calc__status--warn">Renseignez la date d’émission de la facture et la date de paiement pour obtenir l’estimation.</p>';
        return;
      }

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
          <p class="calc__status calc__status--ok">Facture réglée dans le délai autorisé (${delai} jours). Aucune amende n’est calculée dans ce modèle.</p>
        `;
        return;
      }

      // Tout mois de retard entamé compte pour un mois entier
      const monthsStarted = Math.ceil(diffDays / 30);
      // Rate in hundredths of a percent (basis points), fine rounded once to the centime, half up.
      const totalRateBp = bp(bamEl) + BigInt(monthsStarted - 1) * bp(majEl);
      const totalRatePct = Number(totalRateBp) / 100;
      const fine = dh(W.pctOf(ttcC, totalRateBp));

      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Date d’échéance (${delai} j)</span><span class="calc__kpi-val">${fmtDate(due)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Retard constaté</span><span class="calc__kpi-val">${nf0.format(diffDays)} j (${monthsStarted} mois)</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Taux cumulé</span><span class="calc__kpi-val">${pct(totalRatePct)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Amende estimée</span><span class="calc__kpi-val">${fmt(fine)}</span></div>
        </div>
        <p class="calc__status calc__status--warn">Hypothèses saisies : ${pct(bam)} pour le 1er mois + ${monthsStarted - 1} × ${pct(maj)}. Vérifiez le texte en vigueur avant toute déclaration ou paiement.</p>
      `;
    };

    [ttcEl, emitEl, delaiEl, payEl, bamEl, majEl].forEach((el) => el.addEventListener('input', run));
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
      const chutesPct = Math.max(0, num(chutesEl)) / 100;
      const heures = Math.max(0, num(heuresEl));
      const fgPct = Math.max(0, num(fgEl)) / 100;
      const margePct = Math.max(0, num(margeEl)) / 100;
      const tvaPct = Math.max(0, num(tvaEl)) / 100;
      const tauxH = dh(cents(tauxHEl));

      // Integer centimes, each displayed line rounded once (half up); every sum is made of the displayed lines,
      // so HT + TVA = TTC on screen.
      const matAvecChutesC = W.pctOf(cents(matEl), 10000n + bp(chutesEl));
      const moC = W.divRound(bp(heuresEl) * cents(tauxHEl), 100n); // hundredths of hours x centimes
      const fraisChC = cents(fraisChEl);
      const debourseSecC = matAvecChutesC + moC + fraisChC;
      const fraisGenC = W.pctOf(debourseSecC, bp(fgEl));
      const prixRevientC = debourseSecC + fraisGenC;
      const beneficeC = W.pctOf(prixRevientC, bp(margeEl));
      const pvHtC = prixRevientC + beneficeC;
      const tvaC = W.pctOf(pvHtC, bp(tvaEl));
      const pvTtcC = pvHtC + tvaC;
      const matAvecChutes = dh(matAvecChutesC);
      const mo = dh(moC);
      const fraisCh = dh(fraisChC);
      const debourseSec = dh(debourseSecC);
      const fraisGen = dh(fraisGenC);
      const prixRevient = dh(prixRevientC);
      const benefice = dh(beneficeC);
      const pvHt = dh(pvHtC);
      const tva = dh(tvaC);
      const pvTtc = dh(pvTtcC);
      const tauxMarque = pvHtC > 0n ? (benefice / pvHt) * 100 : 0;
      const coef = debourseSecC > 0n ? pvHt / debourseSec : 0;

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
    // --- 6a/6b. Amount in words (French / Arabic): see words.js ---
    const { toFrenchDirhams, toArabicDirhams } = window.MosaidWords;

    const amtEl = document.getElementById('kit-amt');
    const frOut = document.getElementById('kit-fr');
    const arOut = document.getElementById('kit-ar');
    const runWords = () => {
      const val = Number(cents(amtEl)) / 100; // typed text read exactly (comma or dot), capped, never negative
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
      const r = Math.max(0, num(tvaRateEl)) / 100;
      // The typed text goes in as-is: it is read exactly to the centime (1.005 -> 1.01), never through a float.
      const { ht, tva, ttc } = W.vatSplit(tvaAmtEl.value, tvaRateEl.value, tvaModeEl.value);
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

  // =========================================================================
  // 7. PRIX DE REVIENT D'ATELIER (cost.js: pure function, integer centimes)
  // =========================================================================
  const elPr = document.getElementById('calc-pr');
  if (elPr && window.MosaidCost) {
    const $ = (id) => document.getElementById(id);
    const matsEl = $('pr2-mats');
    const outEl = $('pr2-out');
    const f = (c) => fmt(c / 100);
    const dash = '—';
    let seq = 0;

    const addRow = (q, p, s) => {
      const k = ++seq;
      const row = document.createElement('div');
      row.className = 'calc__mat';
      row.setAttribute('role', 'group');
      row.dataset.mat = String(k);
      row.innerHTML = `
        <div class="calc__mat-grid">
          <div class="calc__field"><label for="pr2-m${k}-q">Quantité utile</label><input id="pr2-m${k}-q" type="text" inputmode="decimal" autocomplete="off" value="${q}"></div>
          <div class="calc__field"><label for="pr2-m${k}-p">Prix unitaire (DH HT)</label><input id="pr2-m${k}-p" type="text" inputmode="decimal" autocomplete="off" value="${p}"></div>
          <div class="calc__field"><label for="pr2-m${k}-s">Chute (%)</label><input id="pr2-m${k}-s" type="text" inputmode="decimal" autocomplete="off" value="${s}"></div>
          <button type="button" class="calc__btn calc__mat-del">Supprimer</button>
        </div>`;
      matsEl.appendChild(row);
    };
    const renumber = () => {
      [...matsEl.children].forEach((row, i) => {
        row.setAttribute('aria-label', `Matière ${i + 1}`);
        row.querySelector('.calc__mat-del').setAttribute('aria-label', `Supprimer la matière ${i + 1}`);
        row.querySelector('.calc__mat-del').disabled = matsEl.children.length < 2;
      });
    };

    const run = () => {
      const unitL = $('pr2-lmode').value === 'jours' ? 'jour' : 'heure';
      $('pr2-lqty-l').textContent = `Nombre de ${unitL}s pour le lot`;
      $('pr2-lrate-l').textContent = `Coût par ${unitL} chargé (DH)`;
      $('pr2-oval-l').textContent = $('pr2-omode').value === 'fixed' ? 'Frais généraux (DH pour le lot)' : 'Frais généraux (% des coûts directs)';

      const r = window.MosaidCost.compute({
        qty: $('pr2-qty').value,
        materials: [...matsEl.children].map((row) => {
          const k = row.dataset.mat;
          return { qty: $(`pr2-m${k}-q`).value, price: $(`pr2-m${k}-p`).value, scrap: $(`pr2-m${k}-s`).value };
        }),
        labourQty: $('pr2-lqty').value,
        labourRate: $('pr2-lrate').value,
        machine: $('pr2-machine').value,
        subcontract: $('pr2-sub').value,
        packaging: $('pr2-pack').value,
        overheadMode: $('pr2-omode').value,
        overheadValue: $('pr2-oval').value,
        marginMode: $('pr2-mmode').value,
        marginPct: $('pr2-m').value,
        vatPct: $('pr2-tva').value,
      });

      const unit = (c) => (c === null ? dash : f(c));
      const warns = [];
      if (!r.hasQty) warns.push('Saisissez une quantité produite supérieure à zéro pour obtenir le coût et le prix par unité.');
      if (!r.valid) warns.push('Une marge de 100 % ou plus sur le prix de vente n’a pas de prix de vente : choisissez un pourcentage inférieur à 100.');
      const m = r.marginPriceCents === null ? dash : f(r.marginPriceCents);
      const kept = $('pr2-mmode').value === 'margin';
      outEl.innerHTML = `
        ${warns.map((w) => `<p class="calc__status calc__status--warn"><strong>${esc(w)}</strong></p>`).join('')}
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Coût de revient total (lot, HT)</span><span class="calc__kpi-val">${f(r.totalCents)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Coût de revient par unité (HT)</span><span class="calc__kpi-val">${unit(r.unitCostCents)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Prix de vente du lot HT</span><span class="calc__kpi-val">${unit(r.priceHtCents)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Prix de vente du lot TTC (TVA ${nf0.format(num($('pr2-tva')))} %)</span><span class="calc__kpi-val">${unit(r.priceTtcCents)}</span></div>
        </div>
        <div class="calc__table-wrap">
          <table class="calc__table">
            <caption class="sr-only">Détail du coût de revient du lot</caption>
            <thead><tr><th scope="col">Poste</th><th scope="col" class="num">Montant</th></tr></thead>
            <tbody>
              <tr><td>Matières premières (dont chutes : ${f(r.scrapCents)})</td><td class="num">${f(r.materialsCents)}</td></tr>
              <tr><td>Main-d’œuvre</td><td class="num">${f(r.labourCents)}</td></tr>
              <tr><td>Machine et énergie</td><td class="num">${f(r.machineCents)}</td></tr>
              <tr><td>Sous-traitance</td><td class="num">${f(r.subcontractCents)}</td></tr>
              <tr><td>Emballage et transport</td><td class="num">${f(r.packagingCents)}</td></tr>
              <tr><td>Coûts directs</td><td class="num">${f(r.directCents)}</td></tr>
              <tr><td>Frais généraux</td><td class="num">${f(r.overheadCents)}</td></tr>
              <tr><td><strong>Coût de revient total</strong></td><td class="num"><strong>${f(r.totalCents)}</strong></td></tr>
              <tr><td>Bénéfice sur le prix retenu</td><td class="num">${unit(r.profitCents)}</td></tr>
              <tr><td>Prix de vente HT par unité</td><td class="num">${unit(r.unitPriceHtCents)}</td></tr>
              <tr><td>Prix de vente TTC par unité</td><td class="num">${unit(r.unitPriceTtcCents)}</td></tr>
              <tr><td>TVA sur le lot</td><td class="num">${unit(r.vatCents)}</td></tr>
            </tbody>
          </table>
        </div>
        <h3 class="calc__sub">Marge sur le prix de vente ou majoration sur le coût</h3>
        <p class="calc__hint">Le même pourcentage (${pct(Math.max(0, num($('pr2-m'))))}) donne deux prix de vente HT différents pour le lot :</p>
        <div class="calc__table-wrap">
          <table class="calc__table">
            <caption class="sr-only">Les deux lectures du pourcentage visé</caption>
            <thead><tr><th scope="col">Lecture du pourcentage</th><th scope="col" class="num">Prix de vente HT du lot</th></tr></thead>
            <tbody>
              <tr><td>Marge sur le prix de vente (prix = coût ÷ (1 − taux))${kept ? ' · retenu' : ''}</td><td class="num">${m}</td></tr>
              <tr><td>Majoration sur le coût (prix = coût × (1 + taux))${kept ? '' : ' · retenu'}</td><td class="num">${f(r.markupPriceCents)}</td></tr>
            </tbody>
          </table>
        </div>
        ${r.valid ? `<p>Pour le prix retenu : <strong>taux de marge sur le prix de vente ${r.marginRatePct === null ? dash : pct(r.marginRatePct)}</strong> · <strong>taux de majoration sur le coût ${r.markupRatePct === null ? dash : pct(r.markupRatePct)}</strong>.</p>` : ''}
      `;
    };

    addRow('24', '85', '8');
    addRow('30', '14', '5');
    renumber();
    $('pr2-add').addEventListener('click', () => {
      addRow('0', '0', '0');
      renumber();
      const last = matsEl.lastElementChild;
      last.querySelector('input').focus();
      run();
    });
    matsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.calc__mat-del');
      if (!btn || matsEl.children.length < 2) return;
      btn.closest('.calc__mat').remove();
      renumber();
      $('pr2-add').focus();
      run();
    });
    elPr.addEventListener('input', run);
    elPr.addEventListener('change', run);
    run();
  }

  // =========================================================================
  // 8. TVA ET MARGE COMMERCIALE (margin.js: pure functions, integer centimes)
  // =========================================================================
  const elTv = document.getElementById('calc-tva');
  if (elTv) {
    const modeEl = document.getElementById('tv-mode');
    const amtEl = document.getElementById('tv-amt');
    const rateEl = document.getElementById('tv-rate');
    const outEl = document.getElementById('tv-out');
    const run = () => {
      const { ht, tva, ttc } = W.vatSplit(amtEl.value, rateEl.value, modeEl.value);
      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Montant HT</span><span class="calc__kpi-val">${fmt(ht)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">TVA (${nf0.format(num(rateEl))} %)</span><span class="calc__kpi-val">${fmt(tva)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Montant TTC</span><span class="calc__kpi-val">${fmt(ttc)}</span></div>
        </div>`;
    };
    [modeEl, amtEl, rateEl].forEach((el) => el.addEventListener('input', run));
    run();
  }

  const elTm = document.getElementById('calc-tm');
  if (elTm && window.MosaidMargin) {
    const $ = (id) => document.getElementById(id);
    const modeEl = $('tm-mode');
    const costEl = $('tm-cost');
    const valueEl = $('tm-value');
    const priceEl = $('tm-price');
    const vatEl = $('tm-vat');
    const outEl = $('tm-out');
    const nfCoef = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    const MODES = {
      margin: { label: 'Taux de marge visé (%)', hint: 'Marge divisée par le prix d’achat. 25 % sur 80 DH donne 100 DH HT.' },
      markup: { label: 'Taux de marque visé (%)', hint: 'Marge divisée par le prix de vente HT, toujours sous 100 %. 20 % sur un achat à 80 DH donne 100 DH HT.' },
      coef: { label: 'Coefficient visé', hint: 'Prix de vente divisé par prix d’achat. 1,25 sur 80 DH donne 100 DH HT.' },
    };
    const rate = (bp) => (bp === null ? '—' : pct(bp / 100));
    const dash = '—';

    const run = () => {
      const mode = modeEl.value;
      const known = mode === 'prices';
      $('tm-value-field').hidden = known;
      $('tm-price-field').hidden = !known;
      if (!known) {
        $('tm-value-label').textContent = MODES[mode].label;
        $('tm-value-hint').textContent = MODES[mode].hint;
      }
      const r = known
        ? window.MosaidMargin.fromPrices({ cost: costEl.value, price: priceEl.value, vatPct: vatEl.value })
        : window.MosaidMargin.priceFromCost({ cost: costEl.value, mode, value: valueEl.value, vatPct: vatEl.value });
      if (!r.ok) {
        outEl.innerHTML = '<p class="calc__status calc__status--warn">Un taux de marque doit rester inférieur à 100 % : la marge ne peut pas égaler le prix de vente.</p>';
        return;
      }
      const f = (c) => fmt(c / 100);
      const neg = r.marginCents < 0;
      outEl.innerHTML = `
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Prix de vente HT</span><span class="calc__kpi-val">${f(r.htCents)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">TVA (${nf0.format(num(vatEl))} %)</span><span class="calc__kpi-val">${f(r.tvaCents)}</span></div>
          <div class="calc__kpi calc__kpi--accent"><span class="calc__kpi-label">Prix de vente TTC</span><span class="calc__kpi-val">${f(r.ttcCents)}</span></div>
        </div>
        <div class="calc__kpis">
          <div class="calc__kpi"><span class="calc__kpi-label">Marge en DH (HT)</span><span class="calc__kpi-val">${f(r.marginCents)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Taux de marge (sur l’achat)</span><span class="calc__kpi-val">${rate(r.marginRateBp)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Taux de marque (sur la vente)</span><span class="calc__kpi-val">${rate(r.markupRateBp)}</span></div>
          <div class="calc__kpi"><span class="calc__kpi-label">Coefficient</span><span class="calc__kpi-val">${r.coefficient4 === null ? dash : nfCoef.format(r.coefficient4 / 10000)}</span></div>
        </div>
        ${neg ? '<p class="calc__status calc__status--warn">Le prix de vente est inférieur au prix d’achat : vous vendez à perte.</p>' : ''}`;
    };
    elTm.addEventListener('input', run);
    elTm.addEventListener('change', run);
    run();
  }
})();
