// A settings page is data too (catalogue V-20 "Paramètres"): sections of boxes in two columns, each box a
// checkbox (or none), a title, a description and an optional "→ link". Only a box with `live` is backed by
// an op; every other box is drawn inert in the replica build only (the database has no such setting), as
// stubs everywhere else (plan W-D4).
import type { ApiClient } from '../../api/client';
import type { PermissionCode } from '../../apps/permissions';
import type { LabelKey } from '../../apps/registry';

export interface SettingBox {
  id: string;
  labelKey: LabelKey;
  /** Muted line(s) under the title (only those the catalogue captured). */
  descKey?: LabelKey;
  /** false = a box with no checkbox (e.g. "Valeurs par défaut"). Default true. */
  checkbox?: boolean;
  /** The catalogued state of a stub's checkbox (reference account). */
  on?: boolean;
  /** The "?" help mark after the title (catalogue: Variantes). */
  help?: boolean;
  /** "→ Attributs": drawn inert. */
  linkKey?: LabelKey;
  /** The value key of SettingsDef.live this box reads and writes. */
  live?: string;
  /**
   * A live value the web may read but not change yet (no op: e.g. Prix TTC, company.set_prices_include_vat is
   * missing): drawn disabled with the database's state, for everyone who opens the page, with a plain note.
   */
  readOnly?: true;
  /** A box without checkbox whose description is a live text (SettingsDef.live texts[key], e.g. the VAT rates). */
  text?: string;
  /** A live text value the person types (SettingsDef.live strings[key], e.g. the invoice number format). */
  input?: string;
  /**
   * Only the owner may change it (me.company.isOwner; the database refuses anyone else): everybody else who
   * opens the page sees it disabled with a plain note. The op asks the PIN (step-up) when saved.
   */
  ownerOnly?: true;
}

export interface SettingSection {
  id: string;
  labelKey: LabelKey;
  boxes: SettingBox[];
}

export interface SettingBlock {
  /** Plain explanation shown under the setting while it cannot be turned on. */
  message: string;
  /** Optional in-app target path (already checked with useOpenable). */
  linkTo?: string;
  /** Label for linkTo. */
  linkLabel?: string;
}

export interface SettingsDef {
  key: string;
  /** Left sidebar (one row per app); `selected` is the app of this page. Other rows: replica build only. */
  sidebar: { id: string; labelKey: LabelKey; selected?: boolean }[];
  sections: SettingSection[];
  /** The live values: read hook, writer of the changed ones, and who may change them (else the box is not drawn). */
  live: {
    needs: readonly PermissionCode[];
    useValues: () => {
      data: Record<string, boolean> | undefined;
      texts?: Record<string, string> | undefined;
      /** Values of the `input` boxes. */
      strings?: Record<string, string> | undefined;
      /** Boxes temporarily blocked from being switched on, with a plain explanation and optional link. */
      blocked?: Record<string, SettingBlock | undefined>;
      /** The caller is the owner (ownerOnly boxes are writable). */
      isOwner?: boolean;
      isPending: boolean;
      error: unknown;
      refetch: () => void;
    };
    save: (client: ApiClient, changed: Record<string, boolean>, changedStrings: Record<string, string>) => Promise<void>;
    /** A plain sentence for a known refusal of save (e.g. format_locked) instead of the generic error. */
    errorKeys?: Partial<Record<string, LabelKey>>;
  };
}
