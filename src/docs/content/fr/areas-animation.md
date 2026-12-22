---
title: Flouter, régler ou masquer une zone
nav: Zones et masques
description: Cacher un visage, éclaircir une partie de l'image, découper une forme à la plume et faire suivre un mouvement à une zone.
---

Tout ce qui est sur cette page se trouve dans l'inspecteur, sous `ui:inspector.group.areas`. Une zone appartient toujours à un clip.

## Flouter un visage ou une plaque

![Une zone floutée posée sur les yeux d'une personne dans l'aperçu, et ses réglages dans l'inspecteur.](/docs-images/fr/blur.webp)

1. Sélectionnez le clip et prenez `ui:menu.clip/menu.clip.blurRegion`.
2. Dans l'aperçu, faites glisser la zone sur ce qu'il faut cacher. Ses coins la redimensionnent.
3. Choisissez `ui:inspector.redaction.mode.blur` ou `ui:inspector.redaction.mode.pixelate`, puis `ui:inspector.redaction.amount`.
4. Si le sujet bouge, faites en sorte que la zone [le suive](../areas-animation/#suivre-un-mouvement).

- `ui:inspector.redaction.add` en pose une autre. Un clip peut en porter autant que nécessaire, chacune avec ses réglages. Cliquez sur une zone dans l'aperçu pour la sélectionner.
- `ui:inspector.redaction.invert` fait le contraire : tout est caché, sauf la zone.
- L'œil masque une zone un instant, pour vérifier ce qu'il y a derrière. La corbeille la supprime.

> Pour cacher ce qui ne doit jamais être reconnu, préférez une forte intensité et une zone nettement plus grande que le sujet. Un flou léger peut laisser deviner.

## Régler une partie de l'image

`ui:menu.clip/menu.clip.maskedFx` applique les [réglages de couleur](../colour/) à une zone seulement : `ui:inspector.adjust.brightness`, `ui:inspector.adjust.contrast`, `ui:inspector.adjust.saturation`, `ui:inspector.adjust.temperature`, `ui:inspector.adjust.tint` et `ui:inspector.adjust.sharpen`.

- **Assombrir un ciel trop clair** : un rectangle sur le haut de l'image, la luminosité baissée, un bord très adouci.
- **Attirer l'attention sur un visage** : une ellipse autour, la luminosité un peu montée.
- **Assombrir tout le reste** : la même ellipse, `ui:inspector.localAdjust.invert`, la luminosité baissée.

Ces zones ont un contour ambre dans l'aperçu, les zones floutées un contour bleu.

## La forme d'une zone

Toutes les zones partagent les mêmes réglages, et le masque aussi :

| Réglage | Effet |
| --- | --- |
| `ui:inspector.mask.shape` | `ui:inspector.mask.rect`, `ui:inspector.mask.ellipse` ou `ui:inspector.mask.pen` |
| `ui:inspector.mask.x` `ui:inspector.mask.y` | La place du centre |
| `ui:inspector.mask.width` `ui:inspector.mask.height` | La taille |
| `ui:inspector.mask.feather` | Adoucit le bord, jusqu'à 30 %. Le passage devient invisible |
| `ui:inspector.mask.motion` | Déplace la forme dans le temps |

## Masquer

`ui:inspector.mask` ne garde du clip que ce qui se trouve dans une forme. Le reste devient transparent et laisse voir la piste du dessous.

- **Une facecam ronde** : activez le masque avec `ui:inspector.mask.ellipse`, puis faites glisser le clip où vous voulez.
- **Une personne devant un titre** : placez une copie du plan au-dessus du titre et masquez-la autour de la personne.
- **Un écran partagé à bord incliné** : dessinez le contour d'une moitié à la plume.

`ui:inspector.mask.invert` garde l'extérieur et fait un trou dans la forme. Le masque reste immobile dans le cadre quand vous déplacez le clip derrière lui : prenez ses propres réglages de centre pour le bouger.

## Dessiner un contour à la plume

![Un contour en cours de tracé à la plume autour du sommet d'une montagne, avec ses angles et les poignées d'une courbe.](/docs-images/fr/pen.webp)

1. Sélectionnez le clip. Pour dessiner une zone floutée ou réglée, ouvrez d'abord cette zone. Sinon, la plume dessine le masque du clip.
2. Prenez la plume dans la barre de l'aperçu, ou appuyez sur `ui:inspector.mask.pen` sous `ui:inspector.mask.shape`.
3. `key:click` pose un angle. Appuyez, glissez et lâchez pour faire une courbe.
4. Cliquez sur le premier point pour fermer la forme. Un double-clic la ferme aussi.

- `key:esc` abandonne le tracé en cours.
- Ensuite, revenez à l'outil Sélection avec `key:V` et faites glisser les points ou les poignées des courbes pour les corriger.
- Une forme demande au moins trois points : en dessous, rien n'est gardé.
- Peu de points font une plus belle courbe : un à chaque changement de direction suffit.

**La plume est grisée ?** Sélectionnez d'abord un clip qui a une image.

## Suivre un mouvement

Sur une vidéo, une zone peut accompagner ce qu'elle couvre :

1. Amenez la tête de lecture au moment où le sujet apparaît.
2. Placez la zone dessus, au plus juste.
3. Appuyez sur `ui:inspector.mask.track`. Le suivi part de la tête de lecture et avance.
4. Regardez de nouveau tout le passage.

Si le suivi décroche, revenez à cet endroit, replacez la zone et relancez-le à partir de là. `ui:inspector.mask.clearMotion` efface tout et vous laisse recommencer.

À la main, prenez les losanges à côté de `ui:inspector.mask.offsetX`, `ui:inspector.mask.offsetY`, `ui:inspector.mask.scale` et `ui:inspector.mask.rotation`. Ils fonctionnent comme toutes les [images clés](../animation/) : une au début, une à la fin, d'autres entre les deux si le mouvement n'est pas droit.

> Le suivi peut se perdre quand le sujet passe derrière un obstacle ou sort du cadre. S'il s'agit d'anonymiser quelqu'un, vérifiez l'export image par image à ces moments-là.
