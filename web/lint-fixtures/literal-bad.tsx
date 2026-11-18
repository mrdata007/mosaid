// Planted mistake: a French string typed straight into JSX. Lint must fail on this file.
export function Bad() {
  return <button type="button">Nouveau devis</button>;
}
