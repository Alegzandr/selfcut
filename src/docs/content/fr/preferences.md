---
title: Les préférences
nav: Préférences
description: Changer la langue, l'écriture du temps, la portée des coupes, le fond de l'aperçu et le stockage de vos médias.
---

Ouvrez-les avec `ui:menu.edit/menu.edit.preferences`. Chaque changement s'applique aussitôt et reste en mémoire dans ce navigateur, pour tous vos projets.

## Général

- `ui:topbar.language` : SelfCut parle huit langues. Vos projets ne changent pas avec elle.
- `ui:preferences.timeFormat` : `ui:preferences.timeFormat.decimal` se lit facilement. `ui:preferences.timeFormat.timecode` compte les images, ce qui aide pour un montage à l'image près.
- `ui:preferences.ripple` : ce qui bouge quand vous supprimez un clip en refermant le trou, avec `key:shift+del` par exemple.

| `ui:preferences.ripple` | Ce qui bouge |
| --- | --- |
| `ui:preferences.ripple.track` | Seulement la piste que vous montez. Les autres restent en place |
| `ui:preferences.ripple.all` | Toutes les pistes déverrouillées avancent ensemble, et les titres ou la musique restent calés sur l'image |

Si vos titres se décalent chaque fois que vous retirez un passage, `ui:preferences.ripple.all` est la réponse. La suite dans [Couper](../timeline/).

## Aperçu

`ui:preferences.previewBackground` colore la zone autour de l'image. Elle n'est jamais exportée.

- `ui:preferences.previewBackground.neutral` est le meilleur choix pour [corriger la couleur](../colour/) : il n'influence pas l'œil.
- `ui:preferences.previewBackground.black` montre ce que donnera la vidéo en plein écran.
- `ui:preferences.previewBackground.white` ou `ui:preferences.previewBackground.custom` aide à repérer les bords d'une image sombre.

## Sous-titres

`ui:preferences.captions.model` ouvre la liste des modèles qui transforment la parole en texte. Choisissez celui à utiliser, téléchargez-en un autre ou supprimez-le : voyez [Choisir le modèle](../subtitles/#choisir-le-modèle).

La langue et `ui:subtitles.enhance` ne sont pas ici, car ils changent d'une vidéo à l'autre. Ils sont dans l'onglet `ui:inspector.tab.subtitles`, à côté du bouton.

## Companion

Ce que le Companion, facultatif, a le droit de faire. Il a [sa propre page](../companion/).

## Données

L'espace utilisé, l'endroit où vont vos médias, et le bouton qui efface tout. Tout est expliqué dans [Projets et stockage](../projects/#choisir-où-vont-les-médias).
