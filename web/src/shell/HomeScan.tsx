// F1: the camera shortcut on Home: the existing stock "Scanner" sheet; a product read opens its stock record.
// Loaded on demand, only for a person who may open Analyse › Stock. Nothing is drawn without a camera.
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import '../i18n/ns/inventaire';
import '../i18n/ns/views';
import { BarcodeScanButton } from '../views/scan/BarcodeScanner';
import { iso } from '../views/scan/bidi';
import { useCameraOffered } from '../views/scan/useBarcodeScan';

export function HomeScan() {
  const { t } = useTranslation('inventaire');
  const navigate = useNavigate();
  const offered = useCameraOffered();
  if (!offered) return null;
  return (
    <div className="o-home__scan">
      <BarcodeScanButton
        title={t('scan.stockTitle')}
        closeOnHit
        apply={(hit) => {
          void navigate(`/a/inventaire/stock/${encodeURIComponent(hit.itemId)}`, { state: { from: '/a/inventaire/stock' } });
          return { tone: 'ok', text: t('scan.stockFound', { item: iso(hit.itemName) }) };
        }}
      />
    </div>
  );
}
