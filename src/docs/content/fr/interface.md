---
title: S'y retrouver dans l'éditeur
nav: L'interface
description: Où se trouve chaque chose à l'écran, à quoi sert chaque zone et comment les disposer.
---

## Les zones de l'écran

![L'éditeur et ses six zones numérotées : menus et barre d'outils en haut, bibliothèque à gauche, aperçu au milieu, inspecteur à droite, barre de lecture en dessous, timeline en bas.](/docs-images/fr/areas.webp)

1. **Les menus et la barre d'outils.** Les menus contiennent toutes les commandes, avec leur raccourci à côté. La barre d'outils reprend les plus courantes, puis viennent annuler et rétablir, le bouton `ui:topbar.export` et le format de la vidéo.
2. **La bibliothèque** : ce que vous pouvez ajouter au montage. Ses trois onglets sont `ui:library.tab.media`, `ui:library.tab.effects` et `ui:library.tab.transitions`.
3. **L'aperçu** : l'image sous la tête de lecture. On y déplace et on y redimensionne directement. Voyez [L'aperçu](../preview/).
4. **L'inspecteur** : tous les réglages du clip sélectionné.
5. **La barre de lecture** : magnétisme, hauteur des pistes et zoom de la timeline à gauche, lecture au milieu, définition et zoom de l'aperçu à droite.
6. **La timeline** : votre montage, de gauche à droite. Voyez [Couper sur la timeline](../timeline/).

Un bouton est grisé ? Il lui manque quelque chose, le plus souvent un clip sélectionné. Survolez un bouton pour lire son nom et son raccourci.

## L'inspecteur

![L'inspecteur d'un clip vidéo : les onglets Clip et Sous-titres, puis les réglages rangés par groupe, en commençant par le son.](/docs-images/fr/inspector.webp)

Cliquez sur un clip pour ouvrir ses réglages. Ils sont rangés selon ce que vous cherchez à faire :

| Groupe | Ce qu'il contient |
| --- | --- |
| `ui:inspector.group.sound` | [Volume, balance, effets audio](../audio/) |
| `ui:inspector.group.timing` | [Vitesse](../speed/), [fondus et transition](../titles-transitions/) |
| `ui:inspector.group.framing` | [Position, échelle, rotation, recadrage](../picture/) |
| `ui:inspector.group.color` | [Couleur, looks, courbes, fond vert](../colour/) |
| `ui:inspector.group.areas` | [Flouter, régler ou masquer une partie de l'image](../areas-animation/) |

Un texte, une forme ou un fond affiche ses propres réglages au-dessus de ces groupes. Le second onglet, `ui:inspector.tab.subtitles`, liste tous les textes du montage.

- **Replier un groupe** : cliquez sur son titre. Un point à côté du titre d'un groupe replié indique qu'il contient des réglages : `ui:inspector.group.active`.
- **Taper une valeur** : cliquez sur le nombre au bout d'un curseur, puis `key:enter`.
- **Revenir à la valeur d'origine** : double-cliquez sur le curseur.
- **Régler plusieurs clips à la fois** : sélectionnez-les tous. Seul le réglage que vous touchez change, et il change sur chacun d'eux.

## Disposer l'écran

- Faites glisser la limite entre deux zones pour les redimensionner. Un double-clic la remet à sa place.
- Faites glisser le bord droit des en-têtes de piste pour les élargir.
- `ui:menu.view/menu.view.media`, `ui:menu.view/menu.view.effects`, `ui:menu.view/menu.view.transitions` et `ui:menu.view/menu.view.subtitles` amènent le panneau correspondant au premier plan.
- `ui:menu.edit/menu.edit.preferences` change la langue, le format du temps et la couleur derrière l'aperçu. Chaque option est expliquée dans [Préférences](../preferences/).

Sur un téléphone, les mêmes zones sont disposées autrement : voyez [Monter sur téléphone](../phone/).

## Retrouver une commande

- Cherchez dans les menus : `ui:menu.file`, `ui:menu.edit`, `ui:menu.insert`, `ui:menu.clip`, `ui:menu.view`, `ui:menu.playback` et `ui:menu.help`. Les commandes courantes y sont toutes.
- **Clic droit** sur un clip, un en-tête de piste, un marqueur, une image clé ou un endroit vide de la timeline : le menu propose ce qu'on peut y faire.
- `key:?`, ou `ui:menu.help/menu.help.shortcuts`, affiche tous les raccourcis sans quitter votre montage.
- `ui:menu.help/menu.help.docs` vous ramène ici, et `ui:menu.help/menu.help.about` donne la version que vous utilisez.
