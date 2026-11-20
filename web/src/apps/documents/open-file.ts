// Opening and saving a Drive file from a click (the bytes come from the file route, never through an op). Kept apart from
// the inspector so the record's documents panel (chatter paperclip) does not pull the whole inspector.
import { apiBase } from '../../api/transport';
import { fileUrl } from './logic';

/** Opens an image / PDF in a new tab (the server sends it inline inside a CSP sandbox), on the click only. */
export function openFile(fileId: string): void {
  window.open(fileUrl(apiBase(), fileId), '_blank', 'noopener');
}

/** Saves a file under its name (the server sets the type's extension and Content-Disposition). */
export function downloadFile(fileId: string, name: string): void {
  const a = document.createElement('a');
  a.href = fileUrl(apiBase(), fileId);
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
}
