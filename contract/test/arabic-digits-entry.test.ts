// #360 / #361: every identity entry point reads Arabic-Indic (and Persian) digits as Western ones; nothing else changes.
import { describe, expect, it } from 'vitest';
import {
  AdminPhone,
  LoginIdentifier,
  Phone,
  PartnerPhone,
  RecoveryCode,
  RecoveryContact,
  Rib,
  ShortEnrolCode,
  WebActivateBody,
  WebPasswordLoginBody,
  WebRecoveryStartBody,
  WebPasswordResetStartBody,
  legalIdSchema,
  normalizeContact,
  CinRef,
} from '../src/index.js';

const ar = (s: string) => s.replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)));
const fa = (s: string) => s.replace(/[0-9]/g, (d) => String.fromCharCode(0x06f0 + Number(d)));

describe('login identifier (#361)', () => {
  it('reads the phone as Western digits, keeps + and leaves the password alone', () => {
    const r = WebPasswordLoginBody.parse({ login: `+${ar('212612345678')}`, password: 'AB12-٣٤٥٦-CD' });
    expect(r.login).toBe('+212612345678');
    expect(r.password).toBe('AB12-٣٤٥٦-CD');
    expect(WebPasswordLoginBody.parse({ login: fa('0612345678'), password: 'x' }).login).toBe('0612345678');
  });
  it('an e-mail is never touched', () => {
    expect(normalizeContact('a٣@exemple.ma')).toBe('a٣@exemple.ma');
    expect(LoginIdentifier.parse('  Salma@Exemple.ma ')).toBe('Salma@Exemple.ma');
    // Arabic-Indic and Persian digits inside an e-mail are left exactly as typed (only a phone is read as Western digits).
    expect(LoginIdentifier.parse('  Salma٣@Exemple.ma ')).toBe('Salma٣@Exemple.ma');
    expect(LoginIdentifier.parse(fa('a1@exemple.ma'))).toBe(fa('a1@exemple.ma'));
    expect(WebPasswordLoginBody.parse({ login: 'sara٠٦@exemple.ma', password: 'x' }).login).toBe('sara٠٦@exemple.ma');
  });
  it('the activation body (access sheet + set-up) reads the phone too', () => {
    const r = WebActivateBody.parse({ login: ar('+212612345678'), password: 'x', setup: { email: 'a@b.ma', password: 'x' } });
    expect(r.login).toBe('+212612345678');
  });
  it('still too short -> refused', () => {
    expect(LoginIdentifier.safeParse(ar('0612')).success).toBe(false);
  });
});

describe('recovery and reset (#361)', () => {
  it('contact and 6-digit code', () => {
    expect(WebRecoveryStartBody.parse({ contact: ar('0612345678') }).contact).toBe('0612345678');
    expect(WebPasswordResetStartBody.parse({ contact: 'a@b.ma' }).contact).toBe('a@b.ma');
    expect(RecoveryContact.parse(fa('+212612345678'))).toBe('+212612345678');
    expect(RecoveryCode.parse(ar('123456'))).toBe('123456');
    expect(RecoveryCode.safeParse(ar('12345')).success).toBe(false);
  });
  it('the 12-digit enrolment code', () => {
    expect(ShortEnrolCode.parse(ar('123456789012'))).toBe('123456789012');
  });
});

describe('phones and numbers (#361 sweep)', () => {
  it('staff people phone, admin seat phone, partner phone', () => {
    expect(Phone.parse(`+${ar('212612345678')}`)).toBe('+212612345678');
    expect(AdminPhone.parse(ar('06 12 34 56 78'))).toBe('+212612345678');
    expect(PartnerPhone.parse(ar('0522-11-22-33'))).toBe('0522-11-22-33');
    expect(PartnerPhone.safeParse('abc').success).toBe(false);
  });
  it('legal ids, RIB and CIN', () => {
    expect(legalIdSchema('ice').parse(ar('000123456789017'))).toBe('000123456789017');
    expect(legalIdSchema('ice').safeParse(ar('00012345678901')).success).toBe(false);
    expect(legalIdSchema('taxId').parse(fa('12 345 678'))).toBe('12345678');
    expect(Rib.parse(ar('011519000001205000534921'))).toBe('011519000001205000534921');
    expect(CinRef.parse('BK' + ar('123456'))).toBe('BK123456');
  });
});
