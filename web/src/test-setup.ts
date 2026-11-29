import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// Every app catalogue in full: tests render screens and parts without going through the app's lazy chunk
// (in the app, an app's screens.ts adds its catalogues first; src/i18n/lazy-ns.test.ts checks that).
import.meta.glob('./i18n/ns/*.ts', { eager: true });
import './i18n/shell';

// findBy* / waitFor wait up to 5 s (default 1 s): the screens answer from fixtures at once, but a busy PC
// (other suites running at the same time) can delay a render past 1 s. A real failure still fails.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => cleanup());
