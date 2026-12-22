---
title: "Tutoriel : un moment fort de jeu vidéo"
nav: Un moment de jeu
description: Placer la facecam au-dessus du jeu, ralentir le moment décisif, ajouter des zooms et publier un clip vertical.
---

**Ce que vous allez faire** : un clip vertical avec votre visage en haut, le jeu en dessous, et un ralenti sur le meilleur moment.

**Ce qu'il vous faut** : l'enregistrement d'une partie avec votre facecam dans un coin, d'une vingtaine de secondes. **Le temps à prévoir** : une vingtaine de minutes.

Vous apprendrez la disposition facecam, le ralenti au milieu d'un plan et les zooms rapides.

> Si votre enregistrement dure une heure, trouvez d'abord le moment, divisez des deux côtés avec `key:S`, et supprimez tout le reste avec `key:shift+del`.

## 1. Installer les deux images

1. Commencez un projet vide et faites glisser l'enregistrement sur la timeline.
2. Cliquez sur `9:16` en haut à droite.
3. Cliquez sur le clip, puis prenez `ui:menu.clip/menu.clip.stream`.
4. Le recadrage de la facecam est ouvert : un rectangle ambre s'affiche sur l'enregistrement entier. Placez-le sur votre visage et ajustez ses coins.
5. Appuyez sur `key:esc`.

Vous devez voir votre visage dans le tiers du haut et le jeu dessous. Une nouvelle piste est apparue : elle porte la facecam, sans le son, liée au jeu.

Pour mieux cadrer le jeu, cliquez sur son clip, celui du dessous, et appuyez sur `ui:inspector.crop.edit`. Terminez par `ui:inspector.crop.done`.

## 2. Isoler le moment décisif

1. Lancez la lecture et arrêtez-vous une seconde avant le moment. Appuyez sur `key:S`.
2. Avancez jusqu'à une seconde après. Appuyez de nouveau sur `key:S`.

Toutes les pistes sont coupées à la fois : le jeu, la facecam et le son. Le moment est maintenant un clip à part.

## 3. Faire de la place au ralenti

Un clip ralenti s'allonge. Il faut d'abord écarter la suite.

1. La tête de lecture est encore sur la seconde coupe. Appuyez sur `key:ctrl+shift+A` : tout ce qui suit est sélectionné.
2. Faites-le glisser vers la droite, d'environ cinq secondes.

## 4. Ralentir

1. Cliquez sur le clip du moment, sur la piste du jeu.
2. Dans l'inspecteur, sous `ui:inspector.speed.ramp`, appuyez sur `ui:inspector.speed.ramp.highlight`.
3. Lancez la lecture. L'action ralentit au milieu, puis reprend sa vitesse. La facecam suit.
4. Pour un ralenti plus long, écartez les deux points du creux de la courbe. Pour un plus court, rapprochez-les.
5. Cliquez dans le trou qui reste après le clip et appuyez sur `key:ctrl+backspace`. La suite revient se coller.

Le son s'arrête pendant le ralenti, c'est normal. Ajoutez une musique ou un effet sonore sur une autre piste pour le remplir.

**Le plan suivant apparaît pendant le ralenti ?** Il n'est pas assez loin. `key:ctrl+Z`, et écartez-le davantage.

## 5. Donner du rythme

- Cliquez sur un autre clip du jeu et appuyez sur `key:P` pour un zoom rapide.
- Pour attirer l'œil sur un détail, `ui:menu.clip/menu.clip.maskedFx` éclaircit une seule zone.
- Pour cacher un pseudo, `ui:menu.clip/menu.clip.blurRegion` le floute. Voyez [Flouter un visage ou une plaque](../areas-animation/#flouter-un-visage-ou-une-plaque).

## 6. Ajouter un titre

1. Appuyez sur `key:home`, puis sur `key:T`.
2. Écrivez deux ou trois mots, par exemple « Alexandre contre cinq ».
3. Cliquez sur la timeline, activez `ui:menu.view/preview.guides.social` et placez le titre hors des zones rouges.

La limite entre la facecam et le jeu est un bon endroit : il n'y cache ni l'une ni l'autre.

## 7. Exporter

1. Appuyez sur `key:ctrl+E` et choisissez Full HD 1080p.
2. Si `ui:review.title` signale un texte sous les boutons de l'application, appuyez sur `ui:review.action.moveText`.
3. Appuyez sur le bouton du bas.

> Pour le ralenti le plus fluide, enregistrez vos parties à 60 ou 120 images par seconde.

## Pour aller plus loin

- Dessiner votre propre courbe de vitesse : [Les rampes de vitesse](../speed/#les-rampes-de-vitesse).
- Ajouter des sous-titres à ce que vous dites : [Ajouter des sous-titres](../subtitles/).
- Réutiliser vos réglages sur le clip suivant : [Enregistrer vos propres réglages](../effects/#enregistrer-vos-propres-réglages).
