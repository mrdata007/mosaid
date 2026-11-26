import type { checksDecideMany, checksPage, OpInput, OpOutput } from '@erp/contract';

export type CheckRow = OpOutput<typeof checksPage>['rows'][number];
export type Chunk = OpInput<typeof checksDecideMany>;
export type ChunkResult = OpOutput<typeof checksDecideMany>;
export type ContactType = 'customer' | 'supplier';
export type Selected = Chunk['items'][number] & { type: ContactType; label?: string };
export const MAX_SELECTION = 2000;

export function isContact(type: string): type is ContactType {
  return type === 'customer' || type === 'supplier';
}
export function makeChunks(items: Chunk['items'], approve: boolean, note: string | null): Chunk[] {
  const chunks: Chunk[] = [];
  for (let i = 0; i < items.length; i += 100) {
    chunks.push({ clientEventId: crypto.randomUUID(), approve, note,
      items: items.slice(i, i + 100).map(({ checkId, expectedRev }) => ({ checkId, expectedRev })) });
  }
  return chunks;
}
export async function sendChunks(chunks: readonly Chunk[], first: number, send: (chunk: Chunk) => Promise<ChunkResult>,
  onResult: (result: ChunkResult) => void, stopped: () => boolean) {
  for (let i = first; i < chunks.length && !stopped(); i++) {
    onResult(await send(chunks[i]!));
  }
}
