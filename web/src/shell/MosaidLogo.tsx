// The Mosaid logo (Ali, 2026-12-01): the dark-ink file on the light theme; on the dark theme the copy with the
// white word, the indigo m unchanged. base.css shows one of the two by html[data-theme]; both carry the name,
// and only the shown one is in the accessibility tree.
import logoUrl from '../assets/mosaid-logo.svg';
import logoDarkUrl from '../assets/mosaid-logo-dark.svg';

export function MosaidLogo({ className, alt }: { className?: string; alt: string }) {
  const c = className ? `${className} ` : '';
  return (
    <>
      <img className={`${c}mo-logo--light`} src={logoUrl} alt={alt} />
      <img className={`${c}mo-logo--dark`} src={logoDarkUrl} alt={alt} />
    </>
  );
}
