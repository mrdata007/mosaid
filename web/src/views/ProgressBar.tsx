// A thin progress bar for a card: the server's figures only (value out of max), drawn from the inline start so it
// fills from the right in Arabic. `label` is the spoken name ("Avancement 40 %", "Pièces prêtes : 2 sur 5").
import './progress-bar.css';

export function barRatio(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.min(1, Math.max(0, value / max));
}

export function ProgressBar({ value, max, label, className }: { value: number; max: number; label: string; className?: string }) {
  const pct = Math.round(barRatio(value, max) * 1000) / 10;
  return (
    <span
      className={className ? `o-pbar ${className}` : 'o-pbar'}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(Math.max(value, 0), max)}
    >
      <span className="o-pbar__fill" style={{ inlineSize: `${pct}%` }} />
    </span>
  );
}
