import { AsyncLocalStorage } from 'node:async_hooks';

const modelContext = new AsyncLocalStorage<true>();

/** Any database transaction opened by this handler or its asynchronous work inherits the AI wall. */
export function aiChannel<Receiver, Args extends unknown[], Result>(handler: (this: Receiver, ...args: Args) => Result) {
  return function (this: Receiver, ...args: Args): Result {
    return modelContext.run(true, () => handler.apply(this, args));
  };
}

export const isAiChannel = (): boolean => modelContext.getStore() === true;
