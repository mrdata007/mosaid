import { crc32, createDeflateRaw } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

interface Part {
  name: string;
  data: string | AsyncIterable<string>;
}

/** XLSX packages contain only a few known XML entries. Keep their compressed bytes
 * in memory and pass worksheet XML to deflate in bounded chunks. */
export async function zip(parts: readonly Part[]): Promise<Buffer> {
  const files: Buffer[] = [],
    directory: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    let crc = 0,
      size = 0,
      compressed = 0;
    const chunks: Buffer[] = [];
    async function* bytes() {
      const source = typeof part.data === 'string' ? [part.data] : part.data;
      let block = '';
      for await (const xml of source) {
        block += xml;
        if (block.length < 64 * 1024) continue;
        const data = Buffer.from(block);
        size += data.length;
        crc = crc32(data, crc);
        block = '';
        yield data;
      }
      const tail = Buffer.from(block);
      size += tail.length;
      crc = crc32(tail, crc);
      yield tail;
    }
    await pipeline(Readable.from(bytes()), createDeflateRaw(), async (stream) => {
      for await (const chunk of stream) {
        chunks.push(chunk as Buffer);
        compressed += (chunk as Buffer).length;
      }
    });
    const name = Buffer.from(part.name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed, 18);
    header.writeUInt32LE(size, 22);
    header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    files.push(header, name, ...chunks);
    offset += header.length + name.length + compressed;
  }
  const cd = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, cd, end]);
}
