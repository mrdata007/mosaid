// Same component with the string coming from the catalogue: lint must pass.
export function Good({ label }: { label: string }) {
  return <button type="button">{label}</button>;
}
