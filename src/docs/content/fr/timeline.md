---
title: Couper sur la timeline
nav: La timeline
description: Diviser, raccourcir, déplacer, refermer les trous et organiser les pistes.
---

## Se déplacer

`key:space` lance et arrête la lecture. `key:J`, `key:K` et `key:L` fonctionnent comme sur un banc de montage : arrière, arrêt, avant. Répétez `key:J` ou `key:L` pour accélérer, jusqu'à huit fois la vitesse.

À l'arrêt, les flèches gauche et droite avancent d'une image. Avec `key:ctrl`, elles sautent d'une coupe à l'autre.

La molette fait défiler la timeline, `key:ctrl` et la molette zooment. `key:shift+Z` montre le projet entier.

## Diviser et raccourcir

- `key:S` divise les clips sélectionnés à la tête de lecture. Sans sélection, il divise tous ceux qui s'y trouvent.
- Faites glisser le bord d'un clip pour le raccourcir ou retrouver ce que vous aviez coupé. Rien n'est jamais perdu : le fichier d'origine reste intact.
- `key:[` et `key:]` amènent le début ou la fin du clip à la tête de lecture.
- `key:alt` et glisser fait coulisser la prise à l'intérieur du clip, sans changer sa place ni sa durée.

## Supprimer et refermer

- `key:del` supprime et laisse l'espace vide. Les autres clips ne bougent pas.
- `key:shift+del` supprime et rapproche ce qui suit.
- `key:ctrl+backspace` referme le trou sous la tête de lecture.

Par défaut, seule la piste courante se resserre. Pour décaler toutes les pistes ensemble, changez `ui:preferences.ripple` dans `ui:menu.edit/menu.edit.preferences`.

## Déplacer et copier

Faites glisser un clip pour le déplacer, y compris vers une autre piste. Avec `key:ctrl`, vous en déplacez une copie. `key:ctrl+shift+V` colle à la tête de lecture en poussant ce qui suit pour faire de la place.

Le magnétisme aligne les clips sur les coupes, les marqueurs et la tête de lecture. `key:N` l'active ou le coupe, et `key:shift` l'inverse le temps d'un geste.

## Les pistes

Ajoutez autant de pistes que nécessaire avec `ui:menu.insert/menu.insert.videoTrack` et `ui:menu.insert/menu.insert.audioTrack`, ou lâchez un clip en dehors des pistes existantes. La piste vidéo du haut passe devant les autres.

L'en-tête de chaque piste permet de couper le son, de masquer l'image, de verrouiller et de régler le volume ou l'opacité. Un clic droit ouvre le reste : isoler la piste, la renommer, la déplacer, lui appliquer des effets.

## Marqueurs et région

- `key:M` pose un marqueur. Double-cliquez dessus pour le nommer. Les touches de 1 à 9 y ramènent directement.
- `key:I` et `key:O` délimitent une région. `key:Q` la lit en boucle, et l'export peut se limiter à elle.

## Imbriquer des clips

`key:ctrl+shift+C` réunit les clips sélectionnés en un seul, l'imbrication. Vous pouvez alors lui appliquer un cadrage, un effet ou une vitesse d'un coup. Double-cliquez dessus pour retoucher son contenu, et `ui:menu.clip/comp.up` pour en sortir. La même imbrication peut servir plusieurs fois : une modification s'applique partout.
