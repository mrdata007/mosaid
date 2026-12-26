// Code used by the n8n workflow. build_workflow.py cuts this file at the "// NODE:" lines and puts each part
// in its Code node. The part called "shared" is added at the top of every node, with RULES (see copy_rules.py).

// NODE: shared
const LIMIT = 2000;
const last = (name) => $(name).last().json;
const lead = () => last('Prepare lead');
const settings = () => $('Settings').first().json;

const plain = (t) => t.replace(/[\u2018\u2019]/g, "'").normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .normalize('NFC').toLowerCase();
const wordCount = (t) => t.split(/\s+/).filter((w) => /[a-z0-9\u0621-\u064a]/.test(plain(w))).length;
const numbers = (t) => t.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).match(/\d+(?:[.,]\d+)*/g) || [];
const signed = (texts, lang, name, company) => (new RegExp(RULES.team).test(plain(name))
  ? texts.team[lang].replace('%s', () => company)
  : texts.person[lang].replace('%s', () => name).replace('%s', () => company));
const finishEmail = (body, lang, name, company) => `${body.trim()}\n\n${signed(RULES.signature, lang, name, company)}\n\n${RULES.optOut[lang]}`;
const linkWords = ['de', 'des', 'du', "d'", 'la', 'le', 'les', 'et', '&', 'en', 'pour', '-'];
function shortCompany(text) {
  const name = text.trim().replace(/\s+/g, ' ');
  const words = (name.split(/ [-|–—:] | ?[(|]/)[0].trim() || name).split(' ').slice(0, 5);
  while (words.length > 1 && linkWords.includes(plain(words[words.length - 1]))) words.pop();
  return words.join(' ');
}
const renderWhatsapp = (msg, lang, companyName, name, company) => RULES.whatsapp[lang]
  .replace('%s', () => signed(RULES.intro, lang, name, company))
  .replace('{{1}}', () => shortCompany(companyName))
  .replace('{{2}}', () => msg.trim());

function checkDraft(draft, facts, companyName, name, company) {
  const broken = [];
  const [subject, body, msg] = [draft.email_subject, draft.email_body, draft.whatsapp_msg].map((t) => t.trim());
  const lang = draft.language;
  for (const [part, text] of [['subject', subject], ['email', body], ['whatsapp', msg]]) {
    if (!text) { broken.push(`${part}:empty`); continue; }
    const simple = plain(text);
    for (const [code, pattern, where] of RULES.banned) {
      if (new RegExp(pattern, 'u').test(where === 'raw' ? text : simple)) broken.push(`${part}:${code}`);
    }
    const known = new Set([...numbers(facts), ...RULES.allowedNumbers]);
    if (numbers(text).some((n) => !known.has(n))) broken.push(`${part}:number_not_in_facts`);
    const letters = (simple.match(/[a-z\u0621-\u064a]/g) || []).length;
    const arabic = (simple.match(/[\u0621-\u064a]/g) || []).length;
    if (letters && (lang === 'ar' ? arabic / letters < 0.5 : arabic / letters > 0.2)) broken.push(`${part}:wrong_language`);
  }
  if ([...subject].length > RULES.subjectMax || subject.includes('\n')) broken.push('subject:too_long');
  if (/^(re|tr|fw|fwd)\s*:/.test(plain(subject))) broken.push('subject:fake_reply');
  if (wordCount(finishEmail(body, lang, name, company)) > RULES.emailMax) broken.push('email:too_long');
  if (wordCount(renderWhatsapp(msg, lang, companyName, name, company)) > RULES.whatsappMax) broken.push('whatsapp:too_long');
  if (msg.includes('\n')) broken.push('whatsapp:line_break');
  for (const [part, text] of [['email', body], ['whatsapp', msg]]) {
    if (!/[?؟]$/.test(text)) broken.push(`${part}:must_end_with_question`);
  }
  return broken;
}

function decode(t) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', eacute: 'é', egrave: 'è', agrave: 'à',
    ecirc: 'ê', ccedil: 'ç', ocirc: 'ô', icirc: 'î', acirc: 'â', ugrave: 'ù', ucirc: 'û', rsquo: "'", copy: '©' };
  return t.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, code) => {
    if (code[0] !== '#') return named[code.toLowerCase()] ?? ' ';
    const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
  });
}
function pageText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const meta = (html.match(/<meta[^>]+name=["']description["'][^>]*>/i) || [''])[0];
  const description = (meta.match(/content="([^"]*)"/i) || meta.match(/content='([^']*)'/i) || [])[1] || '';
  const body = html.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|nav|header|footer|form|iframe|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  return decode(`${title} ${description} ${body}`).replace(/\s+/g, ' ').trim();
}
function pageEmails(html, domain) {
  let text = html;
  try { text = decodeURIComponent(html); } catch { /* a stray % sign: use the page as it is */ }
  const all = (text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).map((e) => e.toLowerCase());
  return [...new Set(all)].filter((e) => {
    const host = e.split('@')[1].replace(/^www\./, '');
    return !/\.(png|jpe?g|gif|webp|svg|css|js)$|@(example|domain|sentry|wixpress|email|votre)/.test(e)
      && !/^(john?e?[._-]?doe|jane[._-]?doe|your[._-]?(e?mail|name)|votre[._-]?(e?mail|nom)|exemple|example)@/.test(e)
      && (host === domain || RULES.freeMail.includes(host));
  });
}
const isCompanyAddress = (e) => !RULES.freeMail.includes(e.split('@')[1]) && RULES.companyLocalParts.includes(e.split('@')[0]);
const roleFromTitle = (title) => {
  const t = plain(title || '');
  if (/\b(daf|cfo|raf)\b|financ/.test(t)) return 'daf';
  if (/comptab|accountant|accounting/.test(t)) return 'comptable';
  if (/gerant|\b(ceo|pdg|dg|owner|founder|president|proprietaire|patron)\b|general manager|directeur general|directrice generale|fondat|managing director|associe/.test(t)) return 'gerant';
  return 'unknown';
};

// n8n's Code node has no URL object, so addresses are cut with a pattern.
// Only normal public domain names pass: an address inside the private network is never opened.
function parseUrl(address) {
  const m = String(address || '').trim().match(/^(https?):\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})(:\d+)?(\/[^?#]*)?(\?[^#]*)?(?:#.*)?$/i);
  if (!m || /\.(local|internal|localhost|lan|home)$/i.test(m[2])) return null;
  const origin = `${m[1].toLowerCase()}://${m[2].toLowerCase()}${m[3] || ''}`;
  const path = m[4] || '/';
  return { origin, path, host: m[2].toLowerCase().replace(/^www\./, ''), href: origin + path + (m[5] || '') };
}
function resolveUrl(link, base) {
  const b = parseUrl(base), l = link.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(l)) return parseUrl(l);
  if (l.startsWith('//')) return parseUrl(b.origin.split('//')[0] + l);
  if (l.startsWith('/')) return parseUrl(b.origin + l);
  return parseUrl(b.origin + b.path.replace(/[^/]*$/, '') + l.replace(/^\.\//, ''));
}

// NODE: Check settings
const s = $input.first().json;
if (!s.sender_name) throw new Error('Open the node "Settings" and fill sender_name: every message must say who is writing.');
return [{ json: s }];

// NODE: Prepare lead
const c = $input.first().json;
return [{ json: { ...c, site: parseUrl(c.website)?.href || null } }];

// NODE: Find other pages
const html = String($input.first().json.data || '');
const base = lead().site;
const { origin, host } = parseUrl(base);
const links = [];
for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'#][^>]*>([\s\S]*?)<\/a>/gi)) {
  const u = resolveUrl(decode(m[1]), base);
  if (!u || u.host !== host) continue;
  let path = u.path;
  try { path = decodeURIComponent(path); } catch { /* keep as written */ }
  links.push([u.href, plain(`${path} ${decode(m[2].replace(/<[^>]*>/g, ' '))}`).trim().replace(/\s+/g, '-')]);
}
const pick = (re) => (links.find(([url, words]) => url !== base && re.test(words)) || [])[0];
const about = pick(/a-?propos|about|qui-?sommes|presentation|notre-?(societe|entreprise|histoire)|من-نحن/);
const contact = pick(/contact|اتصل/);
const pages = about ? [['about', about]]
  : [['about', `${origin}/a-propos`], ['about', `${origin}/about`]];
if (contact) pages.push(['contact', contact]);
return pages.map(([kind, url]) => ({ json: { kind, url } }));

// NODE: Collect text and emails
const l = lead();
let homeHtml = '', pages = [];
if (l.site) {
  homeHtml = String(last('Read homepage').data || '');
  const kinds = $('Find other pages').all();
  pages = $input.all().map((item, i) => ({ kind: kinds[i]?.json.kind, html: String(item.json.data || '') }));
}
const home = pageText(homeHtml);
let about = pages.filter((p) => p.kind === 'about').map((p) => pageText(p.html)).find((t) => t && t !== home) || '';
about = about.slice(0, LIMIT / 2);
const text = about ? `${home.slice(0, LIMIT - about.length - 1)} ${about}` : home.slice(0, LIMIT);
const known = l.known_contacts || [];
const checked = known.filter((k) => k.email && k.email_status !== 'unverified');
const have = new Set(checked.map((k) => k.email));
const emails = [...new Set([
  ...known.filter((k) => k.email && k.email_status === 'unverified').map((k) => k.email),
  ...[homeHtml, ...pages.map((p) => p.html)].flatMap((h) => pageEmails(h, l.domain))
    .sort((a, b) => (b.endsWith('@' + l.domain)) - (a.endsWith('@' + l.domain))),
])].filter((e) => !have.has(e)).slice(0, 3);
const shared = { text, checked };
return emails.length ? emails.map((email) => ({ json: { ...shared, email } })) : [{ json: { ...shared, email: '' } }];

// NODE: Sort emails
const rows = $('Collect text and emails').all().map((i) => i.json);
const answers = $input.all().map((i) => i.json);
const map = { ok: 'verified', catch_all: 'catchall', invalid: 'invalid', disposable: 'invalid' };
const contacts = rows.filter((r) => r.email).map((r, i) => ({
  email: r.email, email_status: map[answers[i]?.result] || 'unverified', email_source: 'website',
  is_company_address: isCompanyAddress(r.email), role: 'unknown' }));
const good = [...contacts, ...rows[0].checked].filter((c) => c.email_status === 'verified');
const people = (lead().known_contacts || []).filter((k) => !k.email && (k.linkedin_url || /\S\s+\S/.test(k.full_name || '')))
  .slice(0, 2).map((k) => ({ first_name: (k.full_name || '').split(' ')[0], last_name: (k.full_name || '').split(' ').slice(1).join(' '),
    linkedin_url: k.linkedin_url || '', role: k.role }));
const enrich = settings().use_fullenrich && !good.length && (people.length > 0 || !!lead().domain);
return [{ json: { scraped_text: rows[0].text, contacts, checked: rows[0].checked, people, enrich, search: enrich && !people.length } }];

// NODE: Pick people
const state = last('Sort emails');
let people = state.people;
if (!people.length) {
  people = ($input.first().json.people || []).filter((p) => p.first_name && p.last_name).slice(0, 2).map((p) => ({
    first_name: p.first_name, last_name: p.last_name, linkedin_url: p.social_profiles?.professional_network?.url || '',
    role: roleFromTitle(p.employment?.current?.title) }));
}
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
const data = people.map((p, i) => ({ ...clean({ first_name: p.first_name, last_name: p.last_name,
  linkedin_url: p.linkedin_url, company_name: lead().name, domain: lead().domain }),
  enrich_fields: ['contact.work_emails'], custom: { ref: String(i) } }));
return [{ json: { people, request: { name: 'Mosaid outreach', data } } }];

// NODE: Read job number
return [{ json: { enrichment_id: $input.first().json.enrichment_id || '', polls: 0 } }];

// NODE: Read answer
const before = last('Wait for FullEnrich');
const answer = $input.first().json;
const polls = before.polls + 1;
const finished = ['FINISHED', 'CANCELED', 'CREDITS_INSUFFICIENT'].includes(answer.status);
return [{ json: { enrichment_id: before.enrichment_id, polls, done: finished || polls >= (settings().fullenrich_checks || 3), data: answer.data || [] } }];

// NODE: Choose channel
const state = last('Sort emails');
let found = [];
if (state.enrich && $input.first().json.done) {
  const people = last('Pick people').people;
  const map = { DELIVERABLE: 'verified', HIGH_PROBABILITY: 'catchall', CATCH_ALL: 'catchall', INVALID: 'invalid',
    INVALID_DOMAIN: 'invalid' };
  found = $input.first().json.data.flatMap((d) => {
    const best = d.contact_info?.most_probable_work_email;
    const p = people[Number(d.custom?.ref)];
    return best?.email && p ? [{ email: best.email.toLowerCase(), email_status: map[best.status] || 'unverified',
      email_source: 'fullenrich', is_company_address: isCompanyAddress(best.email.toLowerCase()), role: p.role,
      full_name: `${p.first_name} ${p.last_name}`.trim(), linkedin_url: p.linkedin_url }] : [];
  });
}
const l = lead();
const contacts = [...state.contacts, ...found];
const usable = [...contacts, ...state.checked].some((c) => c.email && c.email_status !== 'invalid');
const mobile = l.whatsapp_valid || (l.known_contacts || []).some((k) => /^\+212[67]\d{8}$/.test(k.phone || ''));
const mode = usable ? 'email' : mobile ? 'whatsapp_only' : 'none';
return [{ json: { company_id: l.id, scraped_text: state.scraped_text, contacts, outreach_mode: mode,
  pipeline_status: 'unreachable', error: mode === 'none' ? 'no email and no mobile number found' : null } }];

// NODE: Prepare AI request
const l = lead(), s = settings(), tries = ($json.tries || 0) + 1;
const facts = [`Name: ${l.name}`, `City: ${l.city || 'unknown'}`, `Activity: ${l.raw_category || 'unknown'}`,
  `Employees: ${l.employee_count || 'unknown'}`, `Found while searching for: ${l.segment_hint || 'unknown'}`,
  `Notes: ${l.source_notes || 'none'}`, `Website text: ${last('Choose channel').scraped_text || 'none'}`]
  .join('\n').replace(/[<>]/g, ' ');
let prompt = `<company_facts>\n${facts}\n</company_facts>`;
if ($json.broken?.length) {
  prompt += `\n\nYour previous draft was refused by an automatic check.\n<previous_draft>\n${JSON.stringify($json.draft)}\n`
    + `</previous_draft>\nRules broken: ${$json.broken.join(', ')}\nWrite it again and fix every one.`;
}
return [{ json: { tries, facts, request: { model: s.claude_model, max_tokens: 16000,
  system: [{ type: 'text', text: RULES.systemPrompt, cache_control: { type: 'ephemeral' } }],
  messages: [{ role: 'user', content: prompt }], fallbacks: 'default',
  output_config: { effort: 'medium', format: { type: 'json_schema', schema: RULES.schema } } } } }];

// NODE: Check message
const base = last('Choose channel'), s = settings();
const { tries, facts } = last('Prepare AI request');
const r = $input.first().json;
let draft = null;
if (r.stop_reason === 'end_turn') {
  try { draft = JSON.parse(r.content.filter((b) => b.type === 'text').map((b) => b.text).join('')); } catch { /* below */ }
}
if (!draft || RULES.schema.required.some((k) => typeof draft[k] !== 'string')
    || !RULES.schema.properties.sector.enum.includes(draft.sector) || !['fr', 'ar'].includes(draft.language)) {
  const error = `Claude: ${r.error?.message || r.error || r.stop_reason || 'no usable answer'}`.slice(0, 500);
  return [{ json: { retry: tries < 3, tries, result: { ...base, pipeline_status: 'failed', error } } }];
}
const broken = checkDraft(draft, facts, lead().name, s.sender_name, s.sender_company);
if (broken.length && tries < 3) return [{ json: { retry: true, tries, draft, broken } }];
const final = { ...draft, email_subject: draft.email_subject.trim(), whatsapp_msg: draft.whatsapp_msg.trim(),
  email_body: finishEmail(draft.email_body, draft.language, s.sender_name, s.sender_company) };
return [{ json: { retry: false, result: { ...base, draft: final, model_used: r.model, rule_violations: broken,
  pipeline_status: broken.length ? 'needs_review' : 'drafted' } } }];
