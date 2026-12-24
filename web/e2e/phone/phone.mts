/** What the trial (trial.mts) asks of a phone. `script` is the body of a function run in the page; it may return a promise. */
export interface Phone {
  name: string;
  goto(url: string): Promise<void>;
  run<T>(script: string): Promise<T>;
  /** A button by its whole name (a pattern), on the plank's card, in the open dialog, or anywhere. */
  tap(name: string, where: 'card' | 'dialog' | 'page'): Promise<void>;
  type(value: string, selector: string, nth?: number): Promise<void>;
  shot(name: string): Promise<void>;
  /** Airplane mode, where the phone has one; the trial shuts the server's door as well. */
  cut(): Promise<void>;
  back(): Promise<void>;
  /** Kill the browser as if swiped away, then open it again. */
  killApp(): Promise<void>;
  restart?(): Promise<void>;
  close(): Promise<void>;
}
