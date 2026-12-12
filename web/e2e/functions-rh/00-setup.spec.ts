import { test } from '@playwright/test';
import { enrolRole } from './helpers';

test('enrol every role once', async ({ browser }) => {
  for (const role of ['owner', 'rh', 'chef_chantier', 'checker', 'worker', 'admin', 'finance', 'ventes', 'office', 'comptable_lecture', 'magasin']) await enrolRole(browser, role);
});
