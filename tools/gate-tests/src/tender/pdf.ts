import { spawnSync } from 'node:child_process';
import { DEFAULT_PYTHON } from '../doc/reader.js';

export interface PageSize {
  width: number;
  height: number;
}

/** Local PDF / image tool. Everything stays in memory: nothing is written to disk. */
export interface PdfTool {
  /** Page sizes at the render scale (about 2 px per PDF point), all pages. */
  pageSizes: (path: string) => PageSize[];
  /** JPEG bytes of page `index` (0-based) resized to width x height. */
  render: (path: string, index: number, width: number, height: number) => Buffer;
}

/** PyMuPDF (fitz) from the set's venv (same Python as G-doc): opens PDFs and plain images alike. */
const PY = [
  'import sys, json, warnings',
  'warnings.filterwarnings("ignore")',
  'import fitz',
  'doc = fitz.open(sys.argv[2])',
  'if sys.argv[1] == "info":',
  '    sys.stdout.write(json.dumps([[round(p.rect.width * 2), round(p.rect.height * 2)] for p in doc]))',
  'else:',
  '    p = doc[int(sys.argv[3])]',
  '    w, h = int(sys.argv[4]), int(sys.argv[5])',
  '    pix = p.get_pixmap(matrix=fitz.Matrix(w / p.rect.width, h / p.rect.height), alpha=False)',
  '    sys.stdout.buffer.write(pix.tobytes("jpeg", jpg_quality=90))',
].join('\n');

function py(python: string, args: string[]): Buffer {
  const r = spawnSync(python, ['-I', '-c', PY, ...args], { maxBuffer: 64 * 1024 * 1024 });
  if (r.error !== undefined) throw new Error(`cannot run ${python}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`pdf tool failed (exit ${String(r.status)}): ${r.stderr.toString().slice(-300)}`);
  return r.stdout;
}

export function pythonPdfTool(python: string = DEFAULT_PYTHON): PdfTool {
  return {
    pageSizes: (path) => (JSON.parse(py(python, ['info', path]).toString()) as [number, number][]).map(([width, height]) => ({ width, height })),
    render: (path, index, width, height) => py(python, ['render', path, String(index), String(width), String(height)]),
  };
}
