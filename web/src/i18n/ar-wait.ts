// The Arabic catalogues on their way, apart from i18n/index.ts: a file the app registry imports can wait for them
// without bringing i18n and its build-time modules into whatever reads the registry (the e2e specs do, in Node).
export const arLoading = new Map<string, Promise<void>>();

/**
 * Around every import() of a chunk with a catalogue of its own: it resolves once the Arabic words the chunk asked
 * for (ns/<ns>.ts) are in, so Arabic screens never appear in French first. No wait in French.
 */
export async function withArabic<T>(chunk: Promise<T>): Promise<T> {
  const mod = await chunk;
  await Promise.all(arLoading.values());
  return mod;
}
