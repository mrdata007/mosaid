# Mosaid screen rules

A member should be able to recognise the next step in French or Arabic on a 375 px phone.

**Actions.** Give each actionable screen one filled primary button for its next permitted task. Use a verb and its object, such as “Créer un devis”. Keep other actions outlined or as labelled links. A read-only screen can offer navigation. Put record deletion, cancellation, revocation and irreversible changes in the labelled ⋯ Actions menu. Name the affected record and consequence in the confirmation dialog. Give the dialog one primary action and return focus to its opener on dismissal.

**Layout and colour.** Use the existing spacing tokens. Use 4 px within tight groups, 8 px between an icon and label, 12 px between fields, 16 px inside phone cards, 24 px between sections and 32 px between major regions. Use indigo `#3B2BF5` for action and ink `#0E0E14` for text. Use one semantic pair per status, with a word or shape alongside it.

| Role | Light text / surface | Meaning |
| --- | --- | --- |
| Success | `#075E39` / `#DFF3E9` | Completed or validated |
| Warning | `#7A4700` / `#FDEBD8` | Due soon or needs attention |
| Danger | `#9E1029` / `#FDE6EA` | Failed, overdue or destructive |

Use the matching customer theme tokens in dark mode. Meet WCAG AA contrast in each state and theme. Normal text needs 4.5∶1, large text 3∶1, and meaningful control boundaries, icons and focus indicators 3∶1. Interactive hit areas measure at least 44 × 44 CSS px, including icon buttons, menu items and checkbox labels. Keep keyboard focus visible.

**Icons and empty states.** Use the Mosaid line icon set in `web/src/views/icons.tsx` and its shell subset. Pair unfamiliar symbols with short visible labels. An empty view names what is missing and the next permitted step. For example, “Aucun devis. Créez votre premier devis.” A filtered list offers to clear filters. Distinguish missing or restricted figures from an actual zero.

**Numbers and Arabic.** Show Western digits in both languages. Group thousands with narrow no-break spaces, use a decimal comma and keep the unit with its value, as in `12 345,67 DH` and `20 %`. Format from integer centimes. Display Moroccan phones as `06 12 34 56 78` or `+212 6 12 34 56 78`, preserving the dialling prefix and the stored value. Keep other international numbers intact. Isolate the complete number, phone, percentage, date or Latin reference with `<bdi dir="ltr">` or an equivalent isolated run. Use logical CSS properties. Mirror navigation arrows and reading order. Offer Français and العربية from first sign-in onward, and update the document language and direction together.

**Review.** Compare the same fixture before and after at 375 and 1440 CSS px, in French and Arabic. Measure the first usable content of Accueil, Paramètres généraux and the Comptabilité dashboard on phone against 1.5 seconds.

Source for this revision: [22 November swarm summary](https://github.com/mrdata007/mosaid/issues/13) and the owner's rollout brief. The full swarm report and Gemini critique are pending.
