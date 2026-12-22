---
title: L'aperçu et ses outils
nav: L'aperçu
description: Zoomer dans l'image, afficher des guides, choisir les outils, fluidifier la lecture et contrôler la lumière avec les scopes.
---

![La barre d'outils de l'aperçu, ses sept boutons numérotés, au-dessus d'une vidéo verticale couverte de rouge là où l'application place ses propres boutons.](/docs-images/fr/toolbar.webp)

## Les outils

1. `ui:preview.tool.select`, `key:V` : sélectionner, déplacer, redimensionner et tourner ce qui est dans l'image.
2. `ui:preview.tool.hand.name`, `key:H` : déplacer la vue quand vous avez zoomé.
3. `ui:preview.tool.zoom.name`, `key:Z` : s'approcher d'un détail.
4. L'outil Forme, `key:R` : [tracer une forme](../titles-transitions/#fonds-et-formes).
5. `ui:preview.tool.pen.name` : [dessiner le contour d'un masque](../areas-animation/#dessiner-un-contour-à-la-plume).
6. `ui:preview.guides` : des lignes et des zones pour aider au cadrage.
7. `ui:preview.view.reset` : revenir à l'image entière.

La main et la loupe ne changent que votre vue, jamais le montage. Plus rien ne bouge quand vous glissez ? Revenez à l'outil Sélection avec `key:V`.

## Zoomer dans l'image

- Avec l'outil Loupe, `key:click` rapproche et `key:alt+click` éloigne. `key:dragMagnifier` zoome sur le cadre tracé.
- `key:ctrl+wheel` zoome là où se trouve le pointeur, quel que soit l'outil.
- `key:middleDrag` déplace la vue, quel que soit l'outil.
- Le menu `ui:preview.zoom.level`, au bout à droite de la barre de lecture, propose des valeurs fixes et `ui:preview.zoom.fit`.

100 % montre l'image entière. Une fois zoomé, l'outil Sélection déplace toujours les clips : prenez la main pour déplacer la vue.

## Les guides

Le bouton `ui:preview.guides` les fait défiler l'un après l'autre, et ils sont aussi dans le menu `ui:menu.view` :

- `ui:preview.guides.safe` : gardez les titres dans le cadre intérieur, certains écrans coupent les bords.
- `ui:preview.guides.thirds` : placez les yeux ou l'horizon sur une ligne, le sujet à un croisement.
- `ui:preview.guides.social` : en rouge, ce que l'application de destination recouvrira avec ses boutons, la légende et le nom du compte.
- `ui:preview.guides.off` libère l'image.

Les guides ne sont jamais exportés.

## Si la lecture peine

Le menu `ui:preview.quality.title`, au bout à droite de la barre de lecture, règle la finesse de l'aperçu : `ui:preview.quality.full`, 1/2, 1/4 ou 1/8. Il commence sur 1/2. Plus il est bas, plus la lecture est fluide.

- L'export n'en dépend pas : il est toujours fait en pleine qualité.
- Pour juger la netteté ou un détail, passez un instant sur `ui:preview.quality.full`.

Si 1/8 saccade encore, voyez [La lecture saccade](../troubleshooting/#la-lecture-saccade).

## Lire les scopes

![La forme d'onde affichée par-dessus l'image, dans l'aperçu d'une interview.](/docs-images/fr/scopes.webp)

L'œil s'habitue à une image, et les écrans ne sont pas tous réglés pareil. Les scopes, eux, la mesurent. Sur ordinateur, appuyez sur le bouton `ui:preview.scopes.title`, en bas à gauche de l'aperçu, et choisissez-en un.

| Scope | Comment le lire |
| --- | --- |
| `ui:preview.scopes.waveform` | La luminosité, de gauche à droite comme dans l'image. En bas le noir, en haut le blanc. Écrasée en haut, les blancs sont brûlés. Écrasée en bas, les noirs n'ont plus de détail |
| `ui:preview.scopes.parade` | La même chose pour le rouge, le vert et le bleu, côte à côte. Sur un objet blanc ou gris, les trois devraient être à la même hauteur. Si le bleu est plus haut, l'image tire vers le bleu |
| `ui:preview.scopes.histogram` | La quantité de zones sombres à gauche et de zones claires à droite. Tout à gauche, l'image est sombre. Tout au milieu, elle est terne |
| `ui:preview.scopes.vectorscope` | Les couleurs, autour d'un centre. Plus on s'éloigne du centre, plus la couleur est forte. Un nuage qui penche d'un côté indique une dominante |

Ils suivent la lecture, et bougent pendant que vous touchez aux réglages du [groupe couleur](../colour/).

## Le volume pendant le montage

Le curseur en haut à droite règle le volume de l'aperçu : cliquez sur le haut-parleur pour le couper, double-cliquez sur le curseur pour revenir à 0 dB. Il ne modifie jamais la vidéo exportée.
