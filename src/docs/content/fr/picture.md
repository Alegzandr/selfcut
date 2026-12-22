---
title: Cadrer et recadrer
nav: Le cadrage
description: Zoomer, déplacer, tourner et recadrer un plan, mettre deux vidéos côte à côte, placer une facecam au-dessus d'un jeu.
---

## Déplacer et redimensionner dans l'aperçu

Cliquez sur un clip dans la timeline, ou directement dans l'image. Un cadre bleu l'entoure.

| Geste | Effet |
| --- | --- |
| Glisser à l'intérieur du cadre | Déplace l'image |
| Glisser un coin | L'agrandit ou la réduit |
| Glisser le milieu d'un bord | L'étire dans un sens |
| Glisser juste à l'extérieur d'un coin | La tourne, avec un arrêt tous les 15 degrés |

Des lignes bleues apparaissent quand l'image est centrée ou touche un bord, et elle s'y colle. Maintenez `key:shift` pour bouger librement.

Les valeurs exactes sont dans l'inspecteur, sous `ui:inspector.group.framing` : `ui:inspector.scale`, `ui:inspector.stretchX`, `ui:inspector.stretchY`, `ui:inspector.positionX`, `ui:inspector.positionY` et `ui:inspector.rotation`. À 100 %, le plan tient dans le cadre. Au-delà, il perd un peu de netteté. `ui:inspector.reset` remet tout en place.

## Remplir le cadre, ou tout montrer

Un plan horizontal dans un projet vertical laisse du vide en haut et en bas. Deux réponses :

- **Remplir** : cliquez sur le bouton du format, en haut, 9:16 par exemple. Les plans sont agrandis jusqu'à ce qu'il n'y ait plus de bande. Faites ensuite glisser chacun sur le côté pour garder le sujet à l'image.
- **Tout montrer** : `key:shift` et clic sur le même bouton. Les bandes restent, ou placez un [fond](../titles-transitions/#fonds-et-formes) derrière.

Après un clic, un message propose de passer de l'un à l'autre. Le changement s'applique à tout le projet.

## Zoomer sur une coupe

`key:P`, ou `ui:menu.clip/menu.clip.punchIn`, passe par 100, 120 et 140 %. Dans une interview, un zoom un plan sur deux suffit souvent à cacher le saut entre deux phrases.

`ui:inspector.zoomAnim` rapproche ou éloigne lentement le cadre pendant toute la durée du clip : au-dessus de 100 % il se rapproche, en dessous il s'éloigne. De quoi donner vie à une photo. Pour un zoom à un moment précis, prenez les [images clés](../animation/).

## Recadrer

`ui:inspector.crop.edit` retire les bords d'un plan, par exemple la barre d'un enregistrement d'écran.

1. Sélectionnez le clip et appuyez sur `ui:inspector.crop.edit`. Le plan entier s'affiche, avec un cadre ambre.
2. Faites glisser les coins pour choisir ce qui reste. Glissez à l'intérieur du cadre pour le déplacer.
3. Appuyez sur `ui:inspector.crop.done`, ou sur `key:esc`.

Le reste du plan est agrandi pour tenir dans l'image. `ui:inspector.cropLeft`, `ui:inspector.cropTop`, `ui:inspector.cropWidth` et `ui:inspector.cropHeight` donnent les valeurs exactes.

Pour garder un cercle ou un contour libre plutôt qu'un rectangle, prenez un [masque](../areas-animation/#masquer).

## Deux vidéos dans la même image

Placez l'un des plans sur une piste au-dessus de l'autre : `ui:menu.insert/menu.insert.videoTrack` s'il n'y en a pas, puis faites-y glisser le clip.

- **Une petite image dans la grande** : tirez un coin du plan du dessus pour le réduire, puis glissez-le dans un angle du cadre.
- **Côte à côte** : réglez `ui:inspector.cropWidth` sur 50 % et `ui:inspector.cropLeft` sur 25 % pour les deux, afin de garder le centre de chacun. Réglez ensuite `ui:inspector.positionX` sur 25 % pour le premier et 75 % pour le second.
- **L'une au-dessus de l'autre** : la même chose avec `ui:inspector.cropHeight`, `ui:inspector.cropTop` et `ui:inspector.positionY`.

Les deux sons s'entendent ensemble : rendez muette l'une des deux pistes si besoin.

## Facecam et gameplay

![Une vidéo verticale en deux bandes, le visage du joueur en haut et le jeu en bas.](/docs-images/fr/stream.webp)

1. Passez le projet en 9:16 et sélectionnez le clip.
2. Prenez `ui:menu.clip/menu.clip.stream`, ou `ui:inspector.streamLayout` dans l'inspecteur.
3. La facecam occupe le haut de l'image et le jeu le reste. Le recadrage de la facecam s'ouvre aussitôt : placez le rectangle sur votre visage, où qu'il soit dans l'enregistrement.
4. Appuyez sur `key:esc`, puis sélectionnez le clip du dessous pour cadrer le jeu de la même façon avec `ui:inspector.crop.edit`.

Les deux images et le son sont liés : une coupe s'applique aux trois. Annulez avec `key:ctrl+Z` si le plan ne s'y prête pas.
