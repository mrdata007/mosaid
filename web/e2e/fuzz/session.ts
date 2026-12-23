// A signed-in owner with every right, on made-up data: the browser never reaches a real server.
import type { Page } from '@playwright/test';
import { PERMISSION_CODES } from '../../src/apps/permissions';
import { GUIDE_TEST_PROOF, guideServer } from '../../src/onboarding/fixtures';
import { SESSION_PROOF_HEADER } from '../../src/onboarding/eligibility';
import { defaultOps, mockApi, type MockOptions } from '../mock-api';

export async function ownerSession(page: Page) {
  await mockApi(page, {
    ops: defaultOps({ permissions: [...PERMISSION_CODES], first: guideServer() } as MockOptions),
    routes: {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Propriétaire' }, headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }) },
      'POST /v1/web/logout': { status: 200, body: { ok: true } },
    },
  });
}
