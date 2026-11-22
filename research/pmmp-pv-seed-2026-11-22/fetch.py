# Slow, polite PV extract downloader (Moroccan connection, human pace, public pages only).
# usage: python -I pv_fetch.py <outdir> [limit]
import sys, time, re, hashlib, json, html, http.cookiejar, urllib.request, urllib.parse, os

OUT = sys.argv[1]
LIMIT = int(sys.argv[2]) if len(sys.argv) > 2 else 10**9
ORIGIN = 'https://www.marchespublics.gov.ma'
GAP = float(os.environ.get('PV_GAP', '1.5'))  # seconds between requests (Ali 2026-11-22: not human pace)
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
last = [0.0]

def get(url):
    wait = last[0] + GAP - time.time()
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept-Language': 'fr-FR,fr;q=0.9'})
    try:
        with opener.open(req, timeout=60) as r:
            body = r.read()
            return r.status, r.headers.get('Content-Type', ''), body
    finally:
        last[0] = time.time()

def detail_url(org, ref):
    return f'{ORIGIN}/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation={ref}&orgAcronyme={org}'

manifest_path = os.path.join(OUT, 'manifest.jsonl')
done = set()
if os.path.exists(manifest_path):
    for line in open(manifest_path, encoding='utf-8'):
        d = json.loads(line); done.add((d['org'], d['ref']))

keys = [k.split(':') for k in open(os.path.join(OUT, 'keys.txt')).read().split()]
os.makedirs(os.path.join(OUT, 'files'), exist_ok=True)
n = 0
with open(manifest_path, 'a', encoding='utf-8') as man:
    for org, ref, page in keys:
        if (org, ref) in done:
            continue
        if n >= LIMIT:
            break
        n += 1
        rec = {'org': org, 'ref': ref, 'listPage': int(page), 'consultationUrl': detail_url(org, ref), 'fetchedAt': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'files': []}
        try:
            st, ct, body = get(rec['consultationUrl'])
            rec['detailStatus'] = st
            text = body.decode('utf-8', 'replace')
            sha = hashlib.sha256(body).hexdigest()
            open(os.path.join(OUT, 'files', sha + '.html'), 'wb').write(body)
            rec['detailSha256'] = sha
            if 'Accès refusé' in text or 'robot' in text.lower() and 'captcha' in text.lower():
                rec['error'] = 'refused'; man.write(json.dumps(rec, ensure_ascii=False) + '\n'); man.flush()
                print('STOP refused', org, ref); break
            links = []
            for m in re.finditer(r'href=["\']([^"\']*EntrepriseDownloadAvisJAL[^"\']*)["\']', text):
                u = urllib.parse.urljoin(ORIGIN + '/index.php', html.unescape(m.group(1)))
                q = urllib.parse.parse_qs(urllib.parse.urlparse(u).query)
                if q.get('refConsultation', [ref])[0] == ref and q.get('idAvis', [''])[0] and u not in links:
                    links.append(u)
            for u in links:
                st2, ct2, b2 = get(u)
                kind = 'pdf' if b2[:5] == b'%PDF-' else ('html' if b'<' in b2[:200] else 'bin')
                s2 = hashlib.sha256(b2).hexdigest()
                open(os.path.join(OUT, 'files', f'{s2}.{kind}'), 'wb').write(b2)
                idavis = urllib.parse.parse_qs(urllib.parse.urlparse(u).query).get('idAvis', [None])[0]
                rec['files'].append({'url': u, 'idAvis': idavis, 'status': st2, 'kind': kind, 'bytes': len(b2), 'sha256': s2, 'file': f'files/{s2}.{kind}'})
            if not links:
                rec['note'] = 'no_download_link_on_detail_page'
        except Exception as e:
            rec['error'] = repr(e)[:300]
        man.write(json.dumps(rec, ensure_ascii=False) + '\n'); man.flush()
        print(n, org, ref, len(rec['files']), rec.get('error', rec.get('note', 'ok')), flush=True)
