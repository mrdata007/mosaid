/** Decode the working copy. The archive always hashes the exact downloaded bytes. */
export function portalEncoding(bytes: Buffer, contentType?: string | null): 'utf-8' | 'windows-1252' {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) return 'utf-8';
  const charset = /charset\s*=\s*["']?\s*([\w.-]+)/i;
  const declared =
    charset.exec(contentType ?? '')?.[1] ??
    /<meta\b[^>]*?charset\s*=\s*["']?\s*([\w.-]+)/i.exec(bytes.toString('latin1', 0, 4096))?.[1];
  if (/^(?:iso-8859-1|latin-?1|windows-1252|cp1252)$/i.test(declared ?? '')) return 'windows-1252';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return 'utf-8';
  } catch {
    return 'windows-1252';
  }
}
