// The one drawing of Messages the shared sets do not have. It points the way the text is read (mo-mirror).
import { base, stroke } from '../../views/icons-shell';

export function SendIcon() {
  return (
    <svg {...base} className="mo-mirror">
      <path {...stroke} d="M2.5 3l11.5 5-11.5 5 1.8-5zM4.3 8H9" />
    </svg>
  );
}
