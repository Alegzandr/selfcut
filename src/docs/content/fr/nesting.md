---
title: Imbriquer des clips
nav: Imbrications
description: Réunir plusieurs clips en un seul, pour le déplacer, le cadrer, le réutiliser ou garder un long montage lisible.
---

Une **imbrication** est un clip qui en contient d'autres. De l'extérieur, elle se comporte comme un seul clip. À l'intérieur, elle a sa propre timeline, avec ses pistes et ses marqueurs.

## Quand c'est utile

- **Une intro ou un écran de fin** fait d'un fond, d'un logo et d'un texte, à déplacer d'un bloc.
- **Un seul réglage pour plusieurs clips** : un zoom, un fondu, une couleur, une vitesse.
- **Le même élément à plusieurs endroits** : modifiez-le une fois, il change partout.
- **Un long montage** : une imbrication par chapitre, et la timeline principale reste courte.

## Créer une imbrication

1. Sélectionnez les clips. Le son qui leur est lié vient avec eux.
2. Appuyez sur `key:ctrl+shift+C`, ou prenez `ui:menu.clip/comp.precompose`.

Les clips sont remplacés par un seul, et l'imbrication s'ouvre. Le volume, l'opacité et les effets des pistes suivent : le résultat garde la même image et le même son.

## Entrer et sortir

![La timeline à l'intérieur d'une imbrication, avec au-dessus le chemin qui ramène à la timeline principale.](/docs-images/fr/nest.webp)

- **Entrer** : double-cliquez sur l'imbrication dans la timeline, ou sélectionnez-la et appuyez sur `key:enter`. `ui:menu.clip/comp.open` fait la même chose.
- **Sortir** : appuyez sur `key:esc`, prenez `ui:menu.clip/comp.up`, ou cliquez sur `ui:comp.mainTimeline` dans le chemin au-dessus de la timeline.

Tant que vous êtes à l'intérieur, l'aperçu et la durée totale sont ceux de l'imbrication. **Où est passé mon montage ?** Vous êtes sans doute dans une imbrication : le chemin au-dessus de la timeline l'indique.

## La réutiliser

Dès qu'un projet a une imbrication, l'onglet `ui:library.tab.media` affiche une section `ui:comp.library`. Chaque carte indique combien de fois elle est utilisée.

- **Faites glisser la carte** sur la timeline, ou appuyez sur le plus, pour l'utiliser une fois encore. Toute modification à l'intérieur s'applique ensuite partout.
- `ui:comp.duplicate`, dans le menu du clic droit, crée une copie indépendante, pour en faire une variante.
- `ui:comp.rename` et les couleurs, dans le même menu, aident à les distinguer. L'inspecteur d'une imbrication les propose aussi.
- `ui:comp.delete` supprime l'imbrication et tous les clips qui la jouent. SelfCut demande confirmation si elle est utilisée.

## Si sa durée a changé

Ajouter ou retirer des clips à l'intérieur ne change pas la longueur du clip déjà posé sur la timeline. Sélectionnez-le et appuyez sur `ui:comp.fit` dans l'inspecteur, ou faites glisser son bord.

## Défaire une imbrication

Sélectionnez-la et prenez `ui:menu.clip/comp.decompose`. Ses clips reviennent sur la timeline, sur de nouvelles pistes. Si l'imbrication elle-même porte une couleur, un masque, des fondus ou une vitesse, un message prévient qu'ils seront perdus.

## Ce qu'elle ne permet pas

- Une imbrication ne peut pas se contenir elle-même, même à travers une autre : `msg:comp.cycleRefused`
- Si vous changez le format du projet, vérifiez le cadrage de vos imbrications : elles gardent la position et l'échelle que vous leur avez données.
