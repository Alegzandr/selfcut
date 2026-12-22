---
title: "Tutoriel : une vidéo verticale sous-titrée"
nav: Une vidéo verticale
description: Transformer une vidéo horizontale en vidéo courte pour TikTok, Reels ou Shorts, recadrée, resserrée, titrée et sous-titrée.
---

**Ce que vous allez faire** : une vidéo verticale de moins d'une minute, tirée d'une vidéo horizontale, que l'on suit même sans le son.

**Ce qu'il vous faut** : une vidéo de quelqu'un qui parle à la caméra, deux ou trois minutes au plus. **Le temps à prévoir** : une vingtaine de minutes la première fois.

Vous apprendrez à changer de format, recadrer, couper, zoomer sur une coupe, écrire un titre, ajouter des sous-titres et exporter.

## 1. Faire entrer la vidéo

1. Ouvrez l'éditeur et commencez un projet vide avec `ui:menu.file/menu.file.new`.
2. Faites glisser votre vidéo sur la timeline.

La vidéo et son audio arrivent sur deux pistes, liés l'un à l'autre. Appuyez sur `key:space` pour lire, et encore une fois pour arrêter.

## 2. La rendre verticale

1. Cliquez sur `9:16` en haut à droite.
2. La vidéo est agrandie jusqu'à remplir le cadre. Si votre sujet est sur le côté, cliquez sur le clip dans la timeline, puis faites glisser l'image de côté dans l'aperçu.

Vous devez voir le visage au milieu, sans bande noire.

## 3. Garder le meilleur

On décide en deux secondes de rester ou non. Commencez directement sur la première phrase intéressante.

1. Lancez la lecture et arrêtez-vous juste avant cette phrase. Avancez image par image avec `key:left` et `key:right`.
2. Appuyez sur `key:S` pour diviser.
3. Cliquez sur le morceau avant la coupe, puis appuyez sur `key:shift+del`. Il disparaît et la suite revient au début.
4. Faites de même avec chaque hésitation : `key:S` avant, `key:S` après, clic sur le morceau du milieu, `key:shift+del`.

**Vous en avez trop retiré ?** `key:ctrl+Z` revient en arrière d'autant d'étapes que vous voulez.

> Rognez les silences plutôt que les mots. Une petite respiration entre deux phrases sonne naturel, aucune donne une impression de hâte.

## 4. Cacher les coupes avec un zoom

Chaque coupe fait un peu sauter le visage. Un changement de taille transforme ce saut en choix.

1. Cliquez sur un clip, un sur deux.
2. Appuyez sur `key:P`. L'image zoome à 120 %.
3. Appuyez encore pour 140 %, et une fois de plus pour revenir à 100 %.

## 5. Écrire le titre

1. Appuyez sur `key:home` pour aller au début, puis sur `key:T`.
2. Dans l'inspecteur, remplacez le texte par votre promesse en cinq ou six mots, par exemple « L'astuce d'Alexandre pour ses interviews ».
3. Cliquez sur la timeline, pour que le clavier revienne à l'éditeur.
4. Activez `ui:menu.view/preview.guides.social`. En rouge, tout ce que l'application recouvrira.
5. Faites glisser le titre dans l'aperçu vers une zone dégagée, plutôt en haut.
6. Donnez-lui un `ui:inspector.outline` ou une `ui:inspector.box` pour qu'il reste lisible.

Le titre dure trois secondes. Faites glisser son bord droit sur la timeline pour le garder plus longtemps.

## 6. Ajouter les sous-titres

1. Clic droit sur l'en-tête de la piste du son, `A1`, puis `ui:ctx.track.captions`.
2. Dans l'onglet `ui:inspector.tab.subtitles`, choisissez la langue, puis appuyez sur `ui:subtitles.generate`.
3. Patientez. La première fois, il faut télécharger le modèle.
4. Relisez chaque ligne et corrigez les noms et les erreurs dans la liste.

Les sous-titres sont placés à la bonne hauteur pour une vidéo verticale. Pour changer leur aspect, voyez [Corriger et mettre en forme](../subtitles/#corriger-et-mettre-en-forme).

> Faites les sous-titres en dernier. Si vous coupez après, il faudra recaler ceux qui se trouvent autour de la coupe.

## 7. Vérifier et exporter

1. Regardez toute la vidéo une fois, depuis `key:home`.
2. Appuyez sur `key:ctrl+E`. Le premier groupe propose déjà TikTok, Reels et Shorts.
3. Choisissez Full HD 1080p.
4. Lisez l'encadré `ui:review.title`. Si un texte est mal placé, `ui:review.action.moveText` le corrige.
5. Appuyez sur le bouton du bas et choisissez où enregistrer le fichier.

Votre vidéo est prête à passer sur votre téléphone et à être publiée.

## Pour aller plus loin

- Ralentir ou accélérer un moment : [Changer la vitesse](../speed/).
- Poser une image par-dessus la voix : le [tutoriel suivant](../tutorial-interview/).
- Faire bouger le titre : [Animer avec des images clés](../animation/).
