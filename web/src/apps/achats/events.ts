// Event ids of the Achats writes by the money rule (comptabilite/money.tsx): one event per record, action and
// content while it is pending; dropped after a success (the next edit is a new write), kept after a failure
// whose outcome is unknown (network, cancelled PIN, bad answer, invalid_event: the same id goes again, the
// server answers the first result), renewed only after a refusal certain to have written nothing.
import { MoneyEvent, refusalOf } from '../comptabilite/money';

const pending = new Map<string, MoneyEvent>();
export async function withEvent<T>(key: string, write: (eventId: string) => Promise<T>): Promise<T> {
  let e = pending.get(key);
  if (!e) pending.set(key, (e = new MoneyEvent()));
  try {
    const out = await write(e.current);
    pending.delete(key);
    return out;
  } catch (err) {
    e.afterFailure(refusalOf(err));
    throw err;
  }
}

