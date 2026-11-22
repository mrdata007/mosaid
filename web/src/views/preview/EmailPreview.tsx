// "Envoyer par email" (catalogue V-03-email) as a PREVIEW: the composer the reference opens, filled from the
// record (subject, the usual text, the PDF as the attachment card), but nothing is ever sent. Sending needs
// Ali's OK and a mail service (plan W12, V9): "Envoyer" and "Enregistrer le modèle" are stubs drawn in the
// replica build only; the pilot build says it plainly and keeps the PDF one click away.
import { meCompany } from '@erp/contract';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { formatMoney } from '../../i18n/format';
import { useLabel } from '../../shell/context';
import { Dialog } from '../dialog/Dialog';
import type { FormDef, PreviewDef } from '../form/types';
import { CaretDownIcon, CheckIcon, CloudUpIcon, PdfFileIcon } from '../icons';
import { showStubs } from '../replica';
import { ErrorState } from '../states/states';
import { openPdf, pdfFileName } from './pdf';
import './preview.css';

// oxlint-disable-next-line typescript/no-explicit-any -- the record type is checked in the form's definition
type AnyPreview = PreviewDef<any>;
// oxlint-disable-next-line typescript/no-explicit-any -- idem
type AnyForm = FormDef<any, any, any>;

export function EmailPreview({ def, form, rec, onClose }: { def: AnyPreview; form: AnyForm; rec: unknown; onClose: () => void }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const session = useSession();
  const company = useOp(meCompany, {});
  const [failure, setFailure] = useState<unknown>(null);
  const doc = label(typeof def.docKey === 'function' ? def.docKey(rec) : def.docKey);
  const number = def.number(rec);
  const ttc = (form.totals?.(rec) ?? []).find((x) => x.big)?.centimes ?? null;
  const fileName = pdfFileName(doc, number, t('preview.draftWord'));
  const vars = { doc, docLower: doc.toLowerCase(), number: number ?? '', company: company.data?.name ?? '', amount: ttc === null ? '' : formatMoney(ttc), name: session.displayName ?? '' };
  const introKey = def.pdf === 'order' ? 'email.introOrder' : number ? 'email.intro' : 'email.introDraft';

  return (
    <Dialog
      title={t('email.title')}
      onClose={onClose}
      buttons={[
        { label: t('email.send'), primary: true, stub: true, onClick: () => undefined },
        { label: t('email.discard'), onClick: onClose },
        { label: t('email.saveTemplate'), stub: true, icon: <CloudUpIcon className="o-email__btn-icon" />, onClick: () => undefined },
      ]}
    >
      <div className="o-email">
        {!showStubs() && (
          <p className="o-form-banner o-email__note" role="note" data-tone="info">
            {t('email.notSent')}
          </p>
        )}
        <div className="o-email__row">
          <span className="o-email__label">{t('email.recipients')}</span>
          <div className="o-email__value">
            <span>{t('email.followers')}</span>
            <span className="o-email__add" aria-disabled="true">
              {t('email.addContacts')}
              <CaretDownIcon className="o-email__caret" />
            </span>
          </div>
        </div>
        <div className="o-email__row">
          <span className="o-email__label">{t('email.subject')}</span>
          <span className="o-email__value" data-testid="email-subject">
            {t(number ? 'email.subjectLine' : 'email.subjectDraft', vars)}
          </span>
        </div>
        <div className="o-email__body" data-testid="email-body">
          <p>{t('email.hello')}</p>
          <p>
            {/* the number and the amount in bold, as the reference's template */}
            <Trans t={t} i18nKey={introKey} values={vars} components={{ b: <strong /> }} />
          </p>
          <p>{t('email.questions')}</p>
          <p>
            {t('email.signatureSep')}
            <br />
            {vars.name}
          </p>
        </div>
        <hr className="o-email__sep" />
        {failure !== null && <ErrorState error={failure} />}
        <button
          type="button"
          className="o-email__file"
          title={t('preview.print')}
          onClick={() => {
            setFailure(null);
            openPdf(session.transport, def.pdf, form.recordId(rec)).catch(setFailure);
          }}
        >
          <PdfFileIcon className="o-email__file-icon" />
          <span className="o-email__file-text">
            <span className="o-email__file-name">{fileName}</span>
            <strong>{t('email.pdf')}</strong>
          </span>
          <CheckIcon className="o-email__file-ok" />
        </button>
        {showStubs() && (
          <div className="o-email__row">
            <span className="o-email__label">{t('email.loadTemplate')}</span>
            <span className="o-email__value o-email__add" aria-disabled="true" />
          </div>
        )}
      </div>
    </Dialog>
  );
}
