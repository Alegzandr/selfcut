---
title: Zones et animation
description: Flouter un visage, régler une partie de l'image, suivre un mouvement et animer avec des images clés.
---

## Flouter un visage ou une plaque

1. Sélectionnez le clip et choisissez `ui:menu.clip/menu.clip.blurRegion`.
2. Dans l'aperçu, placez la zone sur ce qu'il faut cacher. Ses coins la redimensionnent.
3. Choisissez `ui:inspector.redaction.mode.blur` ou `ui:inspector.redaction.mode.pixelate`, et l'intensité.

Un clip peut porter autant de zones que nécessaire. `ui:inspector.redaction.invert` fait le contraire : tout est caché, sauf la zone.

## Suivre un mouvement

Une zone peut accompagner ce qu'elle couvre :

1. Amenez la tête de lecture au moment où le sujet apparaît.
2. Placez la zone dessus, au plus juste.
3. Cliquez sur `ui:inspector.mask.track`. Le suivi part de la tête de lecture et avance.
4. Relisez le passage en entier.

Si le suivi décroche, revenez à cet endroit, replacez la zone et relancez-le à partir de là. `ui:inspector.mask.clearMotion` efface tout et vous laisse recommencer.

> Le suivi peut se perdre quand le sujet passe derrière un obstacle ou sort du cadre. S'il s'agit d'anonymiser quelqu'un, vérifiez l'export image par image à ces moments-là.

## Régler une partie de l'image

`ui:menu.clip/menu.clip.maskedFx` applique les réglages de couleur à une zone seulement : assombrir un ciel, éclaircir un visage. Les zones réglées se suivent et s'animent comme les zones floutées.

## Masquer

Dans `ui:inspector.group.areas`, `ui:inspector.mask` ne garde du clip que ce qui se trouve dans une forme : un rectangle, une ellipse ou un tracé libre à la plume. C'est ce qu'il faut pour un écran partagé ou un plan qui se dévoile. `ui:inspector.mask.feather` adoucit le bord.

Pour dessiner à la plume : un clic pose un angle, un glisser trace une courbe, et un clic sur le premier point ferme la forme.

## Animer avec des images clés

Une image clé retient la valeur d'un réglage à un instant. Entre deux images clés, SelfCut calcule le chemin.

1. Placez la tête de lecture au début du mouvement.
2. Cliquez sur l'icône à gauche du réglage, par exemple `ui:inspector.scale`.
3. Avancez, puis changez la valeur. La seconde image clé se crée seule.

La position, l'échelle, l'étirement, la rotation et tous les réglages de couleur s'animent ainsi.

### Adoucir le mouvement

Un mouvement à vitesse constante paraît mécanique. Sélectionnez ses images clés et appuyez sur `key:F9` pour le lisser.

`key:E` déplie les images clés sous le clip, où elles se déplacent comme des clips. `key:G` ouvre l'éditeur de courbe pour façonner l'accélération à la main.
