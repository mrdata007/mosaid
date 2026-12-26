import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

/** A saved document that is no longer edited opens on its reading page: "Détails et historique" opens the full form. */
export async function fullForm(user?: UserEvent) {
  const more = await waitFor(() => {
    const b = document.querySelector<HTMLButtonElement>('.o-desk-more');
    expect(b).not.toBeNull();
    return b!;
  }, { timeout: 15_000 });
  if (user) await user.click(more);
  else more.click();
  await waitFor(() => expect(screen.queryByRole('button', { name: more.textContent! })).toBeNull());
}
