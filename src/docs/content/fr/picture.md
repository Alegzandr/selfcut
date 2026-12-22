---
title: Cadrage, vitesse et couleur
description: Zoomer, recadrer, ralentir, corriger l'image et incruster un fond vert.
---

## Cadrer

Sélectionnez un clip et manipulez-le dans l'aperçu : déplacez-le, tirez un coin pour l'agrandir, tournez-le. Les valeurs précises sont dans l'inspecteur, groupe `ui:inspector.group.framing`.

- `key:P` alterne entre 100, 120 et 140 %. Un zoom à chaque coupe suffit souvent à masquer un raccord dans une interview.
- `ui:inspector.crop.edit` recadre l'image en traçant un rectangle.
- `ui:inspector.zoomAnim` fait lentement avancer ou reculer le cadre pendant la durée du clip.

## Facecam et gameplay

Passez le projet en 9:16, puis choisissez `ui:menu.clip/menu.clip.stream`. SelfCut fait deux bandes à partir d'une seule vidéo : la facecam en haut, le jeu en bas. Ajustez ensuite le recadrage de chacune.

## Changer la vitesse

Le curseur `ui:inspector.speed` va de 0,1 à 8 fois la vitesse d'origine. La hauteur du son change avec la vitesse.

Pour un ralenti, `ui:inspector.speed.frames` propose deux rendus : `ui:inspector.speed.frames.smooth` mélange les images, `ui:inspector.speed.frames.sharp` les garde distinctes, ce qui convient mieux au texte et aux captures d'écran.

### Rampes de vitesse

`ui:inspector.speed.ramp` fait varier la vitesse au fil du clip, avec quatre départs possibles : `ui:inspector.speed.ramp.slowDown`, `ui:inspector.speed.ramp.speedUp`, `ui:inspector.speed.ramp.highlight` et `ui:inspector.speed.ramp.whip`. Déplacez ensuite les points sur le clip.

Le son d'un clip est coupé tant qu'il porte une rampe. Pour garder un son d'ambiance, posez-le sur une autre piste.

## Corriger la couleur

Le groupe `ui:inspector.group.color` contient la luminosité, le contraste, la saturation, la température, la teinte, le vignettage, le flou et la netteté.

Dans quel ordre s'y prendre :

1. Réglez la luminosité, puis le contraste.
2. Corrigez la température si l'image tire vers le bleu ou l'orange.
3. Terminez par la saturation, d'une main légère.

L'onglet `ui:library.tab.effects` propose aussi des looks tout faits, et `ui:library.lut.import` ajoute les vôtres.

### Courbes et fond vert

Sous `ui:inspector.group.colorAdvanced`, les courbes agissent sur l'ensemble de l'image ou sur une seule couleur.

`ui:inspector.chroma` rend transparente la couleur choisie. Placez le décor sur une piste en dessous, montez `ui:inspector.chroma.similarity` jusqu'à ce que le fond disparaisse, puis `ui:inspector.chroma.smoothness` pour adoucir les bords. `ui:inspector.chroma.spill` retire le reflet vert sur la peau et les cheveux.

## Réutiliser un réglage

Sélectionnez un clip et choisissez `ui:menu.file/menu.file.savePreset`. Le fichier obtenu, en `.sfx`, s'importe dans n'importe quel projet avec `ui:menu.file/menu.file.importPreset`.
