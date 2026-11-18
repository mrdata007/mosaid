import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// findBy* / waitFor wait up to 5 s (default 1 s): the screens answer from fixtures at once, but a busy PC
// (other suites running at the same time) can delay a render past 1 s. A real failure still fails.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => cleanup());
