# Mosaid screen rules

A member should recognise the next step in French or Arabic on a 375 px phone.

**Actions.** Give each actionable screen one filled indigo button for its next permitted task. Use a verb and an object, such as “Créer un devis”. On a new or edited record, show **Enregistrer / حفظ**. Keep secondary actions outlined or labelled links. Put deletion, cancellation of a record, revocation and other irreversible changes in a labelled ⋯ menu. Name the record and consequence in the confirmation. Return focus to the opener on dismissal.

**Layout.** Use 4 px for tight groups, 8 px between an icon and label, 12 px between fields, 16 px for phone gutters and card padding, 24 px between sections and 32 px between major regions. Give editable fields a persistent label and visible boundary. Use one column of detail pairs on phone and at most two on desktop. Keep the client or person, amount and complete status visible on phone list rows.

**Colour and access.** Indigo `#3B2BF5` means action. Ink `#0E0E14` means text. Pair each status with a word or icon. Use the corresponding dark-theme tokens.

| Status | Light-theme text / surface | Meaning |
| --- | --- | --- |
| Success | `#075E39` / `#DFF3E9` | Completed or validated |
| Warning | `#7A4700` / `#FDEBD8` | Due soon or needs attention |
| Danger | `#9E1029` / `#FDE6EA` | Failed, overdue or destructive |

Meet WCAG AA in each theme. Normal text needs 4.5∶1 contrast. Large text, meaningful control boundaries, icons and focus indicators need 3∶1. Give buttons, links, menu items and checkbox labels a 44 × 44 CSS px hit area. Keep keyboard focus visible.

**Icons and empty states.** Use the Mosaid line icons in `web/src/views/icons.tsx` and its shell subset. Pair unfamiliar symbols with short labels. Name the missing item and the next permitted step, for example “Aucun devis. Créez votre premier devis.” Filtered lists offer to clear filters. Distinguish missing figures from zero.

**Numbers and Arabic.** Use Western digits, narrow no-break spaces for thousands and a decimal comma in both languages. Format integer centimes as `12 345,67 DH`. Keep `20 %` together. Display Moroccan phones as `06 12 34 56 78` or `+212 6 12 34 56 78`. Preserve other international prefixes and stored values. Isolate each complete amount, percentage, phone (including masked digits), date and Latin identifier with `<bdi dir="ltr">` or an equivalent isolated run. Use logical CSS and mirror navigation arrows. Honour the browser’s Arabic locale on first sign-in, offer Français and العربية throughout and update document language and direction together.

**Review.** Compare the same fixture at 375 and 1440 CSS px in both languages. From the signed-in launcher, a tap must show the first usable data on Accueil, Paramètres généraux and the Comptabilité dashboard in under 1.5 seconds on phone. Track cold direct links separately in [#27](https://github.com/mrdata007/mosaid/issues/27).

[Swarm report](https://github.com/mrdata007/mosaid/blob/42ea65dc9c6798a213315ca4684230c7267f2528/research/swarm-2026-11-22/mosaid-swarm-report-2026-11-22.md) · [Gemini design critique](https://github.com/mrdata007/mosaid/blob/42ea65dc9c6798a213315ca4684230c7267f2528/research/swarm-2026-11-22/mosaid-design-critique-2026-11-22.md) · [Rollout issue #13](https://github.com/mrdata007/mosaid/issues/13)
