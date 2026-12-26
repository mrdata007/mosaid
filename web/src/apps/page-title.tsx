// The h1 of a screen that has no control panel: the size, face and colour of every other page title.
import type { ReactNode } from 'react';
import './page-title.css';

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="mo-page-title">{children}</h1>;
}
