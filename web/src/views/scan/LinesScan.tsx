// The scan button over a document's editable lines (LinesDef.scan): each scan changes the draft's lines like a
// person typing them (nothing is saved until Enregistrer, as for typed lines). The draft is read fresh on every
// scan (a ref): several quick scans add up.
import { useLayoutEffect, useRef } from 'react';
import { useLabel } from '../../shell/context';
import type { LinesDef } from '../form/types';
import { BarcodeScanButton } from './BarcodeScanner';

export function LinesScan<D, L>({ def, draft, onChange }: { def: LinesDef<D, L>; draft: D; onChange: (d: D) => void }) {
  const label = useLabel();
  const scan = def.scan!;
  const apply = scan.useApply();
  const latest = useRef({ draft, onChange });
  useLayoutEffect(() => {
    latest.current = { draft, onChange };
  });
  return (
    <div className="o-scan-lines">
      <BarcodeScanButton
        title={label(scan.titleKey)}
        qtyToggle
        apply={(hit, qty) => {
          const { draft: d, onChange: change } = latest.current;
          const out = apply(def.get(d), hit, qty);
          if ('refused' in out) return { tone: 'warn', text: out.refused };
          const next = def.set(d, out.lines);
          // the next scan (before React draws again) builds on this one
          latest.current = { draft: next, onChange: change };
          change(next);
          return { tone: 'ok', text: out.text };
        }}
      />
    </div>
  );
}
