// Compile-time tests (run by `tsc --noEmit`, plan W3): each @ts-expect-error line must NOT compile.
// If one ever compiles, the directive itself becomes an error and tsc fails.
import { devicesRevoke, mePermissions, type OpOutput } from '@erp/contract';
import { createClient } from '../client';
import { fixtureTransport } from '../transport';

const client = createClient(fixtureTransport([]));

export async function typeChecks(): Promise<void> {
  // right op, right input: compiles, and the answer type comes from the contract
  const perms: OpOutput<typeof mePermissions> = await client.callOp(mePermissions, {});
  const ok: { ok: true } = await client.callOp(devicesRevoke, { deviceId: '00000000-0000-4000-8000-000000000003' });

  // @ts-expect-error wrong input type (deviceId is a string)
  await client.callOp(devicesRevoke, { deviceId: 5 });
  // @ts-expect-error missing input field
  await client.callOp(devicesRevoke, {});
  // @ts-expect-error unknown op by name: only contract op definitions are accepted
  await client.callOp('devices.nope', {});
  // @ts-expect-error a home-made op object is not an op definition
  await client.callOp({ name: 'devices.nope' }, {});
  // @ts-expect-error the answer type is the contract's (string[]), not a number
  const wrong: number = await client.callOp(mePermissions, {});

  void perms;
  void ok;
  void wrong;
}
