// Explicit, one-shot synthetic evaluation. Never print provider or database errors.
async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--paid-hetzner-20261216' ||
      process.env.NODE_ENV !== 'test' || process.env.TEST_DATABASE_URL) throw new Error('configuration');
  const { evaluateHetzner } = await import('./hetzner.js');
  const { calls, spentEur } = await evaluateHetzner();
  console.log(JSON.stringify({ calls, spentEur }));
}

main().catch(() => {
  console.error('Evaluation stopped. Check configuration and local usage ledger before any further action.');
  process.exitCode = 1;
});
