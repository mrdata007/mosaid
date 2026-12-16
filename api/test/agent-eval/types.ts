export type Task = {
  id: string;
  lang: 'fr' | 'ar' | 'ary';
  channel: string;
  slice: number;
  prompt: string;
  context?: string;
  surface: string;
  setup?: Record<string, unknown>;
  expect: {
    outcome: string;
    records: { kind: string; action: string; target: string; lines?: { sku: string; qty: number }[] }[];
    frozenOp?: string;
  };
};

export type Row = {
  id: string;
  lang: Task['lang'];
  taskType: string;
  pass: boolean;
  reason: string;
  ms: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  unknownCalls: number;
};
