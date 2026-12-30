import { contactSourcesImport } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { chunkRows, contactRow, decodeFile, parseVcards } from '../vcard';

const card = (...l: string[]) => ['BEGIN:VCARD', ...l, 'END:VCARD', ''].join('\r\n');

describe('the phone contacts file', () => {
  it('reads an iPhone card (3.0): groups, several numbers, company, city; the photo is dropped', () => {
    const rows = parseVcards(card('VERSION:3.0', 'N:El Amrani;Sara;;;', 'FN:Sara El Amrani', 'ORG:Atlas Déco;Achats', 'item1.TEL;type=pref:+212 6 61 00 00 01',
      'TEL;type=CELL:0661000002', 'EMAIL;type=INTERNET:sara@example.com', 'item2.ADR;type=WORK:;;12 rue X\\, bloc 3;Rabat;;10000;Maroc', 'NOTE:privé', 'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ', ' SkZJRgABAQ'));
    expect(rows).toEqual([{ name: 'Sara El Amrani', company: 'Atlas Déco', phones: ['+212 6 61 00 00 01', '0661000002'], emails: ['sara@example.com'], city: 'Rabat' }]);
  });

  it('reads an old Android card (2.1): quoted-printable over two lines, Arabic, and N alone', () => {
    const rows = parseVcards(card('VERSION:2.1', 'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:;=D9=85=D8=AD=D9=85=D8=AF=\r\n=20=D8=A8;;;', 'TEL;CELL:0612345678'));
    expect(rows).toEqual([{ name: 'محمد ب', company: '', phones: ['0612345678'], emails: [], city: '' }]);
  });

  it('a long note of an old Android is skipped to its end, even when a line of it looks like a phone', () => {
    const rows = parseVcards(card('VERSION:2.1', 'FN:Sara', 'NOTE;ENCODING=QUOTED-PRINTABLE:appeler=\r\nTEL:0600000000=\r\nEND:VCARD', 'TEL;CELL:0612345678'));
    expect(rows).toMatchObject([{ name: 'Sara', phones: ['0612345678'] }]);
  });

  it('reads 4.0: tel: and mailto: addresses, a quoted parameter with a colon, folded lines', () => {
    const rows = parseVcards(card('VERSION:4.0', 'FN;X-A="a:b;c":Karim', '  Tazi', 'TEL;VALUE=uri;TYPE="voice,cell":tel:+212-661-000-003;ext=5', 'EMAIL:mailto:karim@example.com'));
    expect(rows[0]).toMatchObject({ name: 'Karim Tazi', phones: ['+212-661-000-003'], emails: ['karim@example.com'] });
  });

  it('escaped commas and semicolons stay in the name; a fax counts only when it is alone; groups are skipped', () => {
    const rows = parseVcards(card('N:A\\;B;C\\, D;;;', 'TEL;TYPE=FAX:0522', 'TEL:0523') + card('FN:Fax', 'TEL;TYPE=WORK,FAX:0522') + card('FN:Famille', 'X-ADDRESSBOOKSERVER-KIND:group'));
    expect(rows.map((r) => [r.name, r.phones])).toEqual([['C, D A;B', ['0523']], ['Fax', ['0522']]]);
  });

  it('skips a cut card and goes on; empty text and another kind of file give nothing', () => {
    expect(parseVcards('BEGIN:VCARD\nFN:Cut\nTEL:1\nBEGIN:VCARD\nFN:Whole\nTEL:2\nEND:VCARD')).toMatchObject([{ name: 'Whole' }]);
    expect(parseVcards('')).toEqual([]);
    expect(parseVcards('a;b;c\n1;2;3')).toEqual([]);
  });

  it('reads the letters of UTF-8, UTF-16 and old Windows files', () => {
    expect(decodeFile(new TextEncoder().encode('\ufeffé'))).toBe('é');
    expect(decodeFile(new Uint8Array([0xff, 0xfe, 0xe9, 0]))).toBe('é');
    expect(decodeFile(new Uint8Array([0x43, 0xe9]))).toBe('Cé');
  });

  it('a hostile card still fits what the server accepts', () => {
    const long = '😀'.repeat(400);
    const rows = parseVcards(card(`FN:a${long}`, 'ORG:x\u0000y', ...Array.from({ length: 50 }, (_, i) => `TEL:${i}${'9'.repeat(200)}`)));
    expect(contactSourcesImport.input.safeParse({ rows }).success).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/\\ud[89a-f]|\\u0000/i);
  });

  it('cuts into calls of 200 contacts and 48 KB', () => {
    const small = Array.from({ length: 450 }, (_, i) => contactRow({ name: `C${i}`, phones: ['1'], emails: [] }));
    expect(chunkRows(small).map((c) => c.length)).toEqual([200, 200, 50]);
    const big = Array.from({ length: 200 }, () => contactRow({ name: 'م'.repeat(300), phones: Array.from({ length: 20 }, (_, i) => `${i}`), emails: [] }));
    for (const c of chunkRows(big)) expect(new TextEncoder().encode(JSON.stringify({ rows: c })).length).toBeLessThan(64 * 1024);
    expect(chunkRows([])).toEqual([]);
  });

  it('reads 5 000 contacts with photos quickly', () => {
    const photo = Array.from({ length: 60 }, () => ` ${'A'.repeat(74)}`).join('\r\n');
    const text = Array.from({ length: 5000 }, (_, i) => card(`FN:C${i}`, `TEL:06${i}`, `PHOTO;ENCODING=b:AAAA\r\n${photo}`)).join('');
    const t = performance.now();
    expect(parseVcards(text)).toHaveLength(5000);
    expect(performance.now() - t).toBeLessThan(5000);
  });
});
