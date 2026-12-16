import { GOOGLE_GENERATE_BASE, type HttpFetch } from '../../src/ai/router/adapters/google.js';
import { DEFAULT_PRICES } from '../../src/ai/router/routes.js';

const model = 'gemini-4-hydrogen';

// Reserve ten cents for every physical request including repairs, never
// refunding it. The full UTF-8 body is capped at 16 KiB (text only), and
// 2048 output tokens include thinking. Even 32k input tokens plus 2048
// output tokens would cost under 7 cents at the checked rates.
export function budgeted(send: HttpFetch, reserve: () => void): HttpFetch {
  let remainingCents = 1500;
  return async (url, init) => {
    const price = DEFAULT_PRICES[model]!;
    if (url !== GOOGLE_GENERATE_BASE + model + ':generateContent' || init.method !== 'POST' ||
        price.input !== 1.5 || price.output !== 7.5 || price.cachedInput > price.input ||
        remainingCents < 10 || Buffer.byteLength(init.body) > 16384) throw new Error('evaluation_limit');
    const body = JSON.parse(init.body);
    const output = body.generationConfig?.maxOutputTokens;
    if (!Number.isSafeInteger(output) || output < 1 || output > 2048 ||
        !body.contents.every((c: { parts: object[] }) => c.parts.every(part =>
          Object.keys(part).length === 1 && 'text' in part && typeof part.text === 'string'))) throw new Error('evaluation_input');
    init.signal.throwIfAborted();
    remainingCents -= 10;
    reserve();
    return send(url, init);
  };
}
