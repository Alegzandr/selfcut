---
title: Titres et transitions
description: Écrire à l'image, mettre le texte en forme, poser des fonds et des formes, passer d'un plan à l'autre.
---

## Ajouter un texte

`key:T`, ou `ui:menu.insert/menu.insert.text`, crée un clip de texte à la tête de lecture. Il dure trois secondes, sur une piste au-dessus des images.

1. Écrivez dans le cadre de l'inspecteur. `key:enter` passe à la ligne.
2. Déplacez le texte dans l'aperçu. Des lignes bleues indiquent quand il est centré ou aligné sur un bord.
3. Tirez un coin pour l'agrandir ou le réduire.
4. Sur la timeline, faites glisser les bords du clip pour changer sa durée.

**Le raccourci écrit une lettre ?** Le curseur est encore dans le cadre de texte. Cliquez d'abord sur la timeline.

## Mettre en forme un texte

| Réglage | Ce qu'il fait |
| --- | --- |
| `ui:inspector.font` | Six polices : Archivo, Inter, Anton, Bebas Neue, Playfair Display et Caveat |
| `ui:inspector.style` | La couleur, `ui:inspector.bold`, `ui:inspector.outline` et `ui:inspector.box` |
| `ui:inspector.align` | Cale le texte à gauche, au centre ou à droite de son bloc |
| `ui:inspector.size` | La taille des lettres, en proportion de la hauteur de l'image |
| `ui:inspector.textWidth` | La largeur du bloc. Les lignes trop longues passent à la ligne |

- `ui:inspector.outline` entoure les lettres d'un trait sombre. `ui:inspector.box` pose un panneau arrondi derrière chaque ligne. L'un des deux est presque toujours nécessaire sur des images qui bougent.
- Pour donner le même aspect à plusieurs textes, sélectionnez-les tous avant de changer un réglage.
- Pour réutiliser un titre ailleurs dans la vidéo, copiez-le : `key:ctrl+C`, puis `key:ctrl+V` au bon moment.
- Pour qu'un titre apparaisse et disparaisse en douceur, prenez ses poignées de fondu, comme sur n'importe quel clip.

> Avant de placer un texte pour TikTok, Reels ou Shorts, activez `ui:menu.view/preview.guides.social` : vous verrez les zones que l'application recouvre.

## Fonds et formes

`ui:menu.insert/menu.insert.color` et `ui:menu.insert/menu.insert.gradient` créent un fond plein, utile derrière un titre ou un texte de fin. Dans l'inspecteur, `ui:inspector.fill` passe de l'un à l'autre, `ui:inspector.colors` règle les couleurs et `ui:inspector.direction` oriente le dégradé. Placez la piste du fond sous celle du titre.

Pour une forme, prenez l'outil Forme avec `key:R` et tracez dans l'aperçu. La petite flèche à côté de l'outil permet de choisir entre `ui:preview.shape.rect`, `ui:preview.shape.ellipse` et `ui:preview.shape.polygon`. `key:shift+drag` donne un carré ou un cercle parfait. L'inspecteur propose ensuite :

- `ui:inspector.shape.kind`, pour changer d'avis sur la forme,
- `ui:inspector.shape.fill`, `ui:inspector.shape.stroke` et `ui:inspector.shape.strokeWidth`,
- `ui:inspector.shape.radius` pour les coins d'un rectangle,
- `ui:inspector.shape.sides` pour un polygone, de 3 à 12.

Pour rendre une forme ou un fond transparent, placez-le sur une piste à part et baissez le curseur d'opacité dans [l'en-tête de cette piste](../tracks/#len-tête-de-piste). Un rectangle sombre à 50 % derrière un texte le garde lisible partout.

## Transitions

Deux façons de faire :

- **Faites chevaucher deux clips** d'une même piste. Le passage devient un fondu enchaîné, aussi long que le chevauchement.
- **Choisissez dans l'onglet `ui:library.tab.transitions`** : sélectionnez le second des deux clips, puis double-cliquez sur une transition. Vous pouvez aussi la glisser sur ce clip.

Le second clip recule d'une demi-seconde pour créer le chevauchement, et emmène son son avec lui. Tout ce qui suit reste en place : `key:ctrl+backspace` ferme le trou qui peut apparaître.

| Transition | Pour |
| --- | --- |
| `ui:inspector.transition.dissolve` | Le temps qui passe, un changement de lieu |
| `ui:inspector.transition.dipBlack` | La fin d'un chapitre |
| `ui:inspector.transition.dipWhite` | Un flash, un souvenir |
| Glissement, dans quatre directions | Une liste, une suite de plans semblables |
| `ui:inspector.transition.wipe` | Un avant et après |
| `ui:inspector.transition.zoom` | Quelque chose de vif |

- **Changer la durée** : déplacez ou étirez l'un des deux clips afin de modifier le chevauchement. L'inspecteur affiche le résultat sous `ui:inspector.transition`.
- **Changer le style** : double-cliquez sur une autre transition.
- **La retirer** : écartez les clips jusqu'à ce qu'ils ne se chevauchent plus.

**Elle refuse de s'appliquer ?** `msg:library.transitions.rejected` Fermez le trou avec `key:ctrl+backspace` et recommencez.

La plupart des coupes n'ont besoin d'aucune transition. Une coupe simple passe inaperçue, et c'est souvent ce que l'on cherche.

## Fondus au début et à la fin

Pour ouvrir ou fermer une vidéo sur du noir, faites glisser la poignée dans le coin supérieur du clip. Les réglages exacts sont dans l'inspecteur, sous `ui:inspector.group.timing` : `ui:inspector.fadeIn` et `ui:inspector.fadeOut`, jusqu'à 5 secondes. Le son a [ses propres fondus](../audio/#les-fondus).
