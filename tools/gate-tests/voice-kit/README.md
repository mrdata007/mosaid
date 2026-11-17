# Test de la voix en darija — mode d'emploi

But : savoir si des patrons qui ne lisent pas comprennent des montants et des alertes dits en darija.

**Règle de réussite (spec §5.1) :** les 5 patrons répètent correctement les 10 montants et les 5 alertes. Une seule erreur = ÉCHEC.

## 1. Préparer le kit

Dans le dossier `tools/gate-tests` :

```
npm run voice-kit
```

Cela crée :
- `out/voice-test-sheet.xlsx` — la feuille de notes (onglets `Scores` et `Phrases`)
- `out/audio/manifest.csv` — la liste des fichiers audio à préparer (`phrase_id,engine,file`)

Options : `npm run voice-kit -- --owners 5 --tts nom-du-moteur`

Aucun appel payant, aucune connexion internet.

## 2. Avant la séance (à faire par Ali)

1. **Faire vérifier le texte darija par une personne dont c'est la langue maternelle.** Tout le texte darija est un BROUILLON (« DRAFT — check with a native Darija speaker »). Les montants se disent en **dirhams** (décidé par Ali le 17/11/2026 : les patrons comptent en dirhams, pas en « ryal »).
2. Choisir un moteur de synthèse vocale (TTS) **après avoir vérifié sa licence**, puis relancer avec `--tts nom-du-moteur`.
3. Préparer deux séries d'audio, rangées comme dans `manifest.csv` :
   - `out/audio/tts-<moteur>/A01.mp3` … (voix de synthèse)
   - `out/audio/human/A01.mp3` … (voix enregistrée par une personne — c'est la solution de secours)

## 3. Pendant la séance

Pour chaque patron (Owner 1 à 5) et chaque phrase (A01–A10, L01–L05) :
1. Faire écouter l'audio une fois.
2. Le patron répète ce qu'il a compris.
3. Comparer avec la colonne « Expected answer ».
4. Dans l'onglet `Scores`, taper **1** si c'est juste, **0** si c'est faux.

Une case vide compte comme « pas réussi ».

## 4. Lire le résultat

- Colonne `Total` : nombre de patrons qui ont bien compris la phrase.
- Ligne `Total per owner` : nombre de phrases bien comprises par patron.
- Case `Result` : **PASS** ou **FAIL**, calculée par formule (rien n'est tapé à la main).

Noter le résultat dans la spec, §10.
