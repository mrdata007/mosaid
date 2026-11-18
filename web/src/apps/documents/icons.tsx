// Documents' own line icons (16-unit grid, stroke = currentColor; our drawings, none copied). The card's
// thumbnail zone shows the TYPE icon only (gap V-DO-1): the file itself is never fetched to draw a card.
import { fileKind, type FileKind } from './logic';

type P = { className?: string };
const base = { viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false } as const;
const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const MARK: Record<FileKind, string> = {
  pdf: 'M5.2 9.5h5.6M5.2 11.5h3.6',
  image: 'M4.8 12l2.2-2.6 1.6 1.7 1.2-1.2 1.6 2.1M6.4 7.4a.8.8 0 1 0 0-.1',
  word: 'M5 8.6l.8 3.2.9-2.4.9 2.4.8-3.2',
  excel: 'M5.2 8.5l3.2 3.6M8.4 8.5l-3.2 3.6',
  text: 'M5.2 8.5h5.6M5.2 10.3h5.6M5.2 12.1h3.6',
};

export function FileIcon({ mime, className }: P & { mime: string }) {
  const kind = fileKind(mime);
  return (
    <svg {...base} className={className} data-kind={kind}>
      <path {...stroke} d="M3.5 1.8h6l3 3v9.4h-9z" />
      <path {...stroke} d="M9.5 1.8v3h3" />
      <path {...stroke} d={MARK[kind]} />
    </svg>
  );
}

export function FolderIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M1.5 3.5h4.6l1.5 1.6h6.9v8.4h-13z" />
    </svg>
  );
}
