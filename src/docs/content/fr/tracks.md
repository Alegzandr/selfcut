---
title: Pistes, marqueurs et régions
nav: Pistes, marqueurs, région
description: Organiser le montage en couches, rendre une piste muette ou la verrouiller, laisser des notes sur la timeline et travailler sur un passage.
---

## Comment fonctionnent les pistes

Les pistes sont des couches. La piste vidéo du haut recouvre celles du dessous : un titre ou un plan inséré se place donc au-dessus des images principales. Les pistes audio s'entendent toutes ensemble, quel que soit leur ordre.

- `ui:menu.insert/menu.insert.videoTrack` et `ui:menu.insert/menu.insert.audioTrack` en ajoutent une. Les boutons sous la dernière piste font la même chose.
- Lâcher un clip sous la dernière piste en crée une aussi, du bon type.
- Ajouter un texte, une forme ou un fond crée une piste au-dessus s'il n'y a pas de place libre.

**Un plan cache tout le reste ?** Il est sur une piste du dessus et remplit le cadre. Descendez sa piste, réduisez-le ou baissez son opacité.

## L'en-tête de piste

![L'en-tête d'une piste vidéo, ses commandes numérotées depuis la flèche qui déplie les images clés jusqu'à l'indicateur de niveau.](/docs-images/fr/track.webp)

1. `ui:track.expand` : montre les [images clés](../animation/) sous les clips. `key:E` le fait pour les clips sélectionnés.
2. `ui:track.mute` : la piste ne s'entend plus.
3. `ui:track.solo` : seule cette piste s'entend. Plusieurs peuvent être en solo à la fois.
4. `ui:track.hide` : son image disparaît, y compris de l'export. Pistes vidéo seulement.
5. `ui:track.lock` : on ne peut plus rien y sélectionner, déplacer ni couper.
6. `ui:track.fx.open` : des [effets sur toute la piste](../effects/#des-effets-sur-toute-une-piste).
7. `ui:track.more` : le même menu qu'un clic droit.
8. `ui:a11y.track.volume`, en plus du volume de chaque clip. Un double-clic revient à 0 dB.
9. `ui:a11y.track.opacity`, pour rendre transparent tout ce que porte la piste.
10. L'indicateur de niveau. Un point rouge signale une [saturation](../audio/#lindicateur-de-niveau).

Muet, solo et masqué s'appliquent aussi au fichier exporté. Vérifiez-les s'il manque quelque chose dans la vidéo finale.

## Le menu de la piste

Un clic droit sur l'en-tête donne :

- `ui:track.rename`, ou un double-clic sur le nom. « Voix », « Musique » et « Titres » se lisent mieux que V1, V2 et A1.
- `ui:track.moveUp` et `ui:track.moveDown`, pour changer ce qui recouvre quoi.
- `ui:ctx.track.captions` et `ui:ctx.track.balanceVolume`, pour traiter tous les clips de la piste d'un coup.
- `ui:track.delete`, qui retire la piste avec ses clips. `key:ctrl+Z` la ramène.

## Changer la hauteur des pistes

Le bouton `ui:timeline.trackHeight.label`, dans la barre de lecture, propose `ui:timeline.trackHeight.compact`, `ui:timeline.trackHeight.default` et `ui:timeline.trackHeight.tall`. Compactes, on en voit davantage. Hautes, on lit mieux la forme du son. Les en-têtes compacts laissent de côté l'opacité et l'indicateur de niveau : prenez une taille plus grande pour les retrouver.

## Les marqueurs

Un marqueur est une note collée à un instant : un temps de la musique, une erreur à reprendre, le début d'un chapitre.

- `key:M`, ou `ui:menu.insert/menu.insert.marker`, en pose un à la tête de lecture, même pendant la lecture.
- **Le nommer** : double-cliquez dessus et écrivez.
- **Le déplacer** : faites-le glisser.
- **Changer sa couleur ou le supprimer** : clic droit. Six couleurs sont proposées.
- **Y aller** : cliquez dessus, appuyez sur `key:1` à `key:9`, ou prenez `key:shift+M` et `key:ctrl+shift+M` pour le suivant et le précédent. Le menu `ui:menu.playback` les propose aussi : `ui:menu.playback.nextMarker` et `ui:menu.playback.prevMarker`.

Les clips se collent aux marqueurs : tapez `key:M` en rythme avec la musique, puis posez chaque coupe sur un temps. Un clic droit sur la timeline propose `ui:ctx.timeline.removeAllMarkers`. Les marqueurs n'apparaissent jamais dans la vidéo exportée.

## Travailler sur un passage

Une région délimite un passage, entre deux coins jaunes en haut de la timeline.

1. Appuyez sur `key:I` au début du passage et sur `key:O` à la fin. Vous pouvez aussi glisser sur la barre du haut.
2. Appuyez sur `key:Q`, ou sur le bouton de boucle de la barre de lecture, pour l'écouter en continu.
3. Faites glisser un coin pour l'ajuster.

- Double-cliquez sur un clip pour obtenir une région de sa longueur exacte.
- Cliquez sur la barre du haut pour retirer la région.
- Avec une région, la fenêtre d'export propose de [ne rendre que ce passage](../export/#nexporter-quun-passage).

Les mêmes commandes sont dans le menu `ui:menu.playback` : `ui:menu.playback.regionIn`, `ui:menu.playback.regionOut` et `ui:menu.playback.loop`.
