// A settings page is data too (catalogue V-20 "Paramètres"): sections of boxes in two columns, each box a
// checkbox (or none), a title, a description and an optional "→ link". Only a box with `live` is backed by
// an op; every other box is drawn inert in the replica build only (the database has no such setting), as
// stubs everywhere else (plan W-D4).
import type { ReactNode } from 'react';
import type { ApiClient } from '../../api/client';
import type { PermissionCode } from '../../apps/permissions';
import type { LabelKey } from '../../apps/registry';

export interface SettingConfirm {
  titleKey: LabelKey;
  bodyKey: LabelKey;
  pointKeys: readonly LabelKey[];
  confirmKey: LabelKey;
  backKey: LabelKey;
}

export interface SettingBox {
  id: string;
  labelKey: LabelKey;
  /** Muted line(s) under the title (only those the catalogue captured). */
  descKey?: LabelKey;
  /**
   * The description stays written under the title instead of behind the "i" (2026-12-17): a consequence, a limit,
   * a state or an instruction people must read without asking. Only a pure explanation goes behind the "i".
   */
  descAlways?: boolean;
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
   * A live value the web may read but not change yet (no op): drawn disabled with the database's state, for everyone
   * who opens the page, with a plain note.
   */
  readOnly?: true;
  /**
   * Drawn as read-only for visitors without `live.needs`, and editable for those who have `live.needs`
   * (e.g. Prix TTC: everyone on Ventes › Paramètres can see whether prices are HT or TTC, only company.edit toggles it).
   */
  showReadOnly?: true;
  /** A box without checkbox whose description is a live text (SettingsDef.live texts[key], e.g. the VAT rates). */
  text?: string;
  /** A live text value the person types (SettingsDef.live strings[key], e.g. the invoice number format). */
  input?: string;
  validateText?: (value: string) => LabelKey | null;
  previewText?: (value: string) => string;
  /**
   * With `input` and `previewText`: ready values, offered as radio buttons named by their example (the saved value
   * joins them when it is none of these). The free text field sits behind "Plus d'options": no code on screen.
   */
  presets?: readonly string[];
  /**
   * With `input`: the value is one of these choices, drawn as radio buttons instead of a text field (e.g. 0727
   * "Votre société récupère-t-elle la TVA sur ses achats ?" Oui = 'ht' / Non = 'ttc'). Read only: the chosen label.
   */
  options?: readonly { value: string; labelKey: LabelKey }[];
  /**
   * Only the owner may change it (me.company.isOwner; the database refuses anyone else): everybody else who
   * opens the page sees it disabled with a plain note. The op asks the PIN (step-up) when saved.
   */
  ownerOnly?: true;
  /**
   * FW1 (UX audit MOS-UX-003): switching this `live` box ON asks first, on Enregistrer, with a sheet that says what
   * becomes final (`pointKeys`, one line each). The texts may name the page's `strings` values (e.g. {{numberFormat}}).
   * The safe answer (`backKey`) is the default one. Switching it off asks nothing.
   */
  confirmOn?: SettingConfirm;
  /**
   * Asks first when toggling this `live` box in EITHER direction (on -> off or off -> on).
   * Controlled dynamically via `SettingsDef.live.useValues().askConfirm[key]`: omitted or true asks; false skips.
   */
  confirmChange?: SettingConfirm;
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
      /**
       * Boxes temporarily blocked from being switched on (by `live` key), or an `input` box that can no longer be
       * changed (by `input` key: drawn read only), with a plain explanation and optional link.
       */
      blocked?: Record<string, SettingBlock | undefined>;
      /** Plain warnings drawn under a box (by its `live` or `input` key), whatever its state. */
      notes?: Record<string, readonly string[] | undefined>;
      /** Extra action / control drawn under a box (by its `live` or `input` key), e.g. 0728 TTC -> HT switch tool. */
      extra?: Record<string, ReactNode | undefined>;
      /** Per-key gate for `confirmChange`: `false` skips confirmation (e.g. company has no documents yet). */
      askConfirm?: Record<string, boolean | undefined>;
      /**
       * A way to the screen where this box is really changed (by its `live` or `input` key; the path already checked
       * with useOpenable), e.g. FW1 (MOS-UX-018): Ventes' read-only "Facturation en service" -> Comptabilité's switch.
       */
      links?: Record<string, { to: string; label: string } | undefined>;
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
