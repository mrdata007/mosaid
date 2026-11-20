// Saves a text the server answered (the demo-requests CSV) as a file in the browser. Nothing is kept in the page:
// the object URL is released right after the click. Response.text() drops the server's leading BOM, and French
// Excel needs it to read the accents as UTF-8, so it is put back here (QA STOP 3 S3-1).
export const BOM = String.fromCharCode(0xfeff);

export function saveCsv(text: string, fileName: string, doc: Document = document): Blob {
  const blob = new Blob([text.startsWith(BOM) ? text : BOM + text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const a = doc.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    a.style.display = 'none';
    doc.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
  return blob;
}
