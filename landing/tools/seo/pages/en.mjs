// One English overview for people who search in English. The product itself is not in English; the page says so.
const updated = '2026-12-02';

export default [
  {
    file: 'erp-software-morocco.html', lang: 'en', updated: '2026-12-06', crumb: 'ERP software in Morocco',
    alternates: { fr: 'logiciel-erp-maroc.html', ar: 'ar-erp.html' },
    title: 'ERP software in Morocco for small businesses | Mosaid',
    description: 'ERP in Morocco from 299 DH HT a month. Compare Basic, Pro and Marchés. Try Mosaid free for 7 days with 200 AI credits and no card.',
    h1: 'ERP software in Morocco for small and mid-sized companies',
    lead: 'Mosaid brings invoicing software for Morocco, purchasing, stock, payroll, cheques and LCN, workshops, construction sites and public tenders into one web application. The interface is in French, with Arabic screens; it is not available in English.',
    card: ['ERP software in Morocco', 'English overview.'],
    related: ['logiciel-erp-maroc.html', 'logiciel-marches-publics-maroc.html', 'comptabilite-facturation-maroc.html'],
    sections: [
      {
        id: 'covers', h2: 'What this ERP covers',
        body: `<ul><li><strong>Sales and invoicing</strong>: quotes, orders, delivery notes, invoices in Moroccan dirhams, credit notes, payments by cash, cheque, bill of exchange or transfer.</li><li><strong>Purchasing and stock</strong>: supplier orders, receipts, warehouses, lots, expiry dates, stock counts.</li><li><strong>Payroll (Pro and Marchés)</strong>: monthly, daily and hourly payslips, CNSS, AMO, CIMR and IR calculations, salary advances, bank transfer files and accounting entries.</li><li><strong>Cheques and LCN (Pro and Marchés)</strong>: received and issued portfolio, deposit slips, cheque books and calibrated printing on bank forms.</li><li><strong>Construction</strong>: site records, material requests, site stock and daily roll call on a phone. Usable as an ERP for construction in Morocco (Pro plan).</li><li><strong>Workshops and trade</strong>: production steps, cost price, price lists, customer credit limits.</li><li><strong>Public tenders in Morocco</strong>: tender files, required documents, bank guarantees, price schedule, contract follow-up.</li></ul>`,
        image: { src: 'img/shots/hero-fr.webp', width: 1600, height: 1000, alt: 'Mosaid home screen in French: money owed, cash, sales and upcoming public tender dates (fictitious data)', caption: 'The home screen, in French (Fictitious data / Données fictives).' },
      },
      {
        id: 'limits', h2: 'What it does not do',
        body: `<p>Mosaid is not general-ledger accounting software for Morocco: bookkeeping under the Moroccan chart of accounts stays with your accountant. It shows a monthly VAT summary but files no return. It is not connected to the Moroccan tax administration’s system for Morocco e-invoicing (e-invoicing in Morocco is not yet live here), does not connect directly to banks and does not submit bids on the public procurement portal. It has no offline mode and no store app.</p>`,
      },
      {
        id: 'tenders', h2: 'Public procurement in Morocco',
        body: `<p>Notices for public tenders in Morocco are published on the official portal, marchespublics.gov.ma. Mosaid helps a bidding company organise each file and follow the contract afterwards; it does not replace the portal. Recommendations and an AI opinion on a tender file are in pilot, in the Marchés plan.</p>`,
      },
      {
        id: 'price', h2: 'Price and trial',
        body: `<p>Basic costs 299 DH HT per month for 1–2 users, Pro 799 DH HT for 3–8 users, and Marchés 1,600 DH HT for unlimited users. Monthly AI allowances are 2,000, 5,500 and 11,000 credits respectively. Annual subscriptions include two months free. Contact Mosaid for monthly activation. Bank transfers are available for 6 or 12 months prepaid. 7-day free trial (200 AI credits included, no card required).</p>`,
      },
    ],
    faq: [
      ['Is there an English version of the software?', 'No. The application is in French, with Arabic screens. This English page is an overview for people who search in English.'],
      ['Can data be imported from spreadsheets?', 'Yes. Customers, suppliers, items, employees, stock, open invoices and price rules can be imported from Excel or CSV files.'],
    ],
  },
];
