// 2026-12-22: the one question every save asks (record form, window, the page's own API client): does a date box here
// show a text that is not a date? The mark itself is tested with the box (views/form/__tests__/date-file-inputs.test.tsx).
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import '../i18n';
import { DateInput } from '../views/form/DateInput';
import { badDateIn } from './bad-date';

const Box = ({ id, stops }: { id: string; stops?: 'page' | 'form' | 'nothing' }) => <DateInput id={id} ariaLabel={id} value="2026-12-15" onChange={() => {}} stops={stops} />;
const SAYS = 'Date invalide (jj/mm/aaaa)';

async function mistype(user: ReturnType<typeof userEvent.setup>, id: string) {
  await user.clear(screen.getByLabelText(id));
  await user.type(screen.getByLabelText(id), '31/11/2026');
}
/** The question asked from a click: whatever the box says next is drawn. */
const ask = (root: ParentNode | null, stops?: 'page') => {
  let answer = false;
  act(() => {
    answer = badDateIn(root, stops);
  });
  return answer;
};

it('no mistyped date: the save goes on and the cursor stays where it is', async () => {
  const user = userEvent.setup();
  render(<><Box id="a" /><button type="button">Enregistrer</button></>);
  await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
  expect(ask(document)).toBe(false);
  expect(ask(null)).toBe(false);
  expect(screen.getByRole('button', { name: 'Enregistrer' })).toHaveFocus();
});

it('a mistyped date holds the save back: the cursor goes to the first such box', async () => {
  const user = userEvent.setup();
  render(<><Box id="a" /><Box id="b" /><Box id="c" /></>);
  await mistype(user, 'c');
  await mistype(user, 'b');
  await user.click(screen.getByLabelText('a'));
  expect(ask(document)).toBe(true);
  expect(screen.getByLabelText('b')).toHaveFocus();
  expect(screen.getByLabelText('b')).toHaveValue('31/11/2026'); // the typed text stays, to be corrected
});

it('a mistyped date says so even when the save came without leaving the box', async () => {
  const user = userEvent.setup();
  render(<Box id="a" />);
  await mistype(user, 'a');
  expect(screen.queryByText(SAYS)).toBeNull();
  expect(ask(document)).toBe(true);
  expect(screen.getByText(SAYS)).toBeInTheDocument();
  expect(screen.getByLabelText('a')).toHaveFocus();
});

it("a mistyped date that stops only its own form is no reason to hold back the rest of the page ('page')", async () => {
  const user = userEvent.setup();
  render(<><Box id="a" stops="form" /><Box id="b" /></>);
  await mistype(user, 'a');
  expect(ask(document, 'page')).toBe(false);
  expect(ask(document)).toBe(true);
  await mistype(user, 'b');
  expect(ask(document, 'page')).toBe(true);
  expect(screen.getByLabelText('b')).toHaveFocus();
});

it('a mistyped date in a folded part of the page: the part is opened, so that it can be seen', async () => {
  const user = userEvent.setup();
  render(<details open><summary>Plus</summary><Box id="a" /></details>);
  await mistype(user, 'a');
  const fold = document.querySelector('details')!;
  fold.open = false;
  expect(ask(document)).toBe(true);
  expect(fold.open).toBe(true);
});
