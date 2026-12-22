---
title: Animer avec des images clés
nav: L'animation
description: Faire évoluer un réglage dans le temps, adoucir le mouvement et le façonner dans l'éditeur de courbe.
---

Une image clé retient la valeur d'un réglage à un instant. Entre deux images clés, SelfCut calcule le chemin : c'est ainsi qu'une image se déplace, qu'un zoom démarre sur le bon mot ou qu'un plan perd lentement ses couleurs.

## Créer un mouvement

Par exemple, un zoom sur un visage :

1. Sélectionnez le clip et placez la tête de lecture là où le zoom doit commencer.
2. Dans l'inspecteur, cliquez sur le losange à gauche de `ui:inspector.scale`. Il devient bleu : la première image clé est posée.
3. Avancez la tête de lecture jusqu'à la fin du mouvement.
4. Changez l'échelle. La seconde image clé se crée toute seule.
5. Revenez en arrière et lancez la lecture.

Dès lors, toute modification de ce réglage pose une image clé à la tête de lecture, ou met à jour celle qui s'y trouve. Déplacer ou redimensionner dans l'aperçu compte aussi.

Vous pouvez animer `ui:inspector.positionX`, `ui:inspector.positionY`, `ui:inspector.scale`, `ui:inspector.stretchX`, `ui:inspector.stretchY`, `ui:inspector.rotation`, tous les [réglages de couleur](../colour/) et le [mouvement d'une zone](../areas-animation/#suivre-un-mouvement). Pour faire apparaître ou disparaître quelque chose, prenez plutôt ses [fondus](../titles-transitions/#fondus-au-début-et-à-la-fin).

**Pour rester immobile entre deux mouvements**, posez deux images clés de même valeur : une là où le premier mouvement finit, une là où le suivant commence.

## Voir et déplacer les images clés

![Une piste dépliée sur la timeline, avec une ligne par réglage et les points blancs des images clés.](/docs-images/fr/keyframes.webp)

`key:E`, ou la flèche dans l'en-tête de la piste, déplie une ligne par réglage sous les clips.

| Geste | Effet |
| --- | --- |
| `key:click` sur une image clé | La sélectionne et y amène la tête de lecture |
| `key:ctrl+click` | L'ajoute à la sélection |
| `key:dragBackground` | En sélectionne plusieurs |
| `key:drag` | Change son instant |
| `key:del` | La supprime. Le clip reste |
| Clic droit | Propose le lissage, l'éditeur de courbe et `ui:ctx.keyframe.delete` |

Pour ne plus animer un réglage du tout, supprimez toutes ses images clés. Dans l'inspecteur, cliquer de nouveau sur le losange ne retire que celle qui est sous la tête de lecture.

## Adoucir le mouvement

Un mouvement à vitesse constante paraît mécanique. Le lissage le fait démarrer et s'arrêter comme dans la réalité. Sélectionnez les images clés, puis :

| Lissage | Touches | Effet |
| --- | --- | --- |
| `ui:inspector.easing.linear` | `key:alt+1` | Vitesse constante |
| `ui:inspector.easing.in` | `key:alt+2` ou `key:shift+F9` | Démarre en douceur |
| `ui:inspector.easing.out` | `key:alt+3` ou `key:ctrl+shift+F9` | S'arrête en douceur |
| `ui:inspector.easing.inOut` | `key:alt+4` ou `key:F9` | Les deux : le plus naturel |
| `ui:inspector.easing.hold` | `key:alt+5` | Aucun mouvement, puis un saut à la valeur suivante |

Le lissage d'une image clé règle le chemin qui va d'elle à la suivante. Les nouvelles images clés prennent `ui:inspector.easing.inOut`.

## L'éditeur de courbe

![L'éditeur de courbe : la courbe du mouvement, ses deux poignées, et les lissages tout prêts en dessous.](/docs-images/fr/curves.webp)

Pour façonner un mouvement à la main, sélectionnez une image clé et appuyez sur `key:G`, ou prenez le bouton `ui:timeline.curveEditor` au-dessus des en-têtes de piste.

- De gauche à droite, le temps passe. De bas en haut, le mouvement avance. Une courbe raide est un mouvement rapide, une courbe plate un mouvement lent.
- Faites glisser les deux poignées rondes pour la modifier. Un double-clic sur l'une d'elles la remet en place.
- Les boutons du dessous appliquent un lissage tout prêt.

**Pas de poignées ?** `ui:inspector.easing.hold` n'a pas de courbe, pas plus qu'une sélection qui mélange plusieurs lissages.

## Si le mouvement n'est pas celui attendu

- **Il commence dès le début du clip** : il manque la première image clé à l'endroit où il devrait démarrer.
- **Il glisse lentement pendant longtemps** : deux images clés sont très éloignées. Ajoutez-en une juste avant le mouvement, avec la valeur de la première.
- **Rien ne bouge** : il n'y a qu'une image clé, ou elles ont toutes la même valeur.
- **Un autre réglage saute** : l'outil Sélection a changé la position et l'échelle en même temps dans l'aperçu. Dépliez la piste et supprimez les images clés en trop.

Pour un simple zoom lent sur tout un clip, `ui:inspector.zoomAnim` le fait [sans aucune image clé](../picture/#zoomer-sur-une-coupe).
