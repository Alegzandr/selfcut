---
title: "Tutoriel : une interview propre, en musique"
nav: Une interview ou un podcast
description: Retirer les erreurs, égaliser les voix, couvrir les coupes avec d'autres plans et poser une musique sous la conversation.
---

**Ce que vous allez faire** : une interview sans hésitations, avec une voix facile à suivre, quelques plans pour l'illustrer et une musique discrète.

**Ce qu'il vous faut** : l'enregistrement d'une conversation, un ou deux autres plans, et une musique que vous avez le droit d'utiliser. **Le temps à prévoir** : une trentaine de minutes pour cinq minutes de vidéo.

Vous apprendrez à retirer une erreur, traiter une voix, couvrir une coupe avec un autre plan et doser une musique. Pour un podcast audio, passez l'étape 4.

## 1. Faire entrer la conversation

1. Commencez un projet vide avec `ui:menu.file/menu.file.new`.
2. Faites glisser l'enregistrement sur la timeline.
3. Déposez les autres plans et la musique dans l'onglet `ui:library.tab.media` de la bibliothèque, où ils attendront. Sur la timeline, ils se placeraient après l'interview.

## 2. Retirer les erreurs

Écoutez tout une fois sans rien couper. Pendant cette première écoute, appuyez sur `key:M` à chaque problème : un marqueur reste à cet endroit. Passez ensuite de l'un à l'autre avec `key:shift+M`.

1. Placez la tête de lecture juste avant l'erreur et appuyez sur `key:S`.
2. Placez-la juste après et appuyez de nouveau sur `key:S`.
3. Cliquez sur le morceau du milieu et appuyez sur `key:shift+del`.

L'image et le son sont coupés ensemble, et la suite avance.

> Coupez dans un silence, ou sur la première lettre d'un mot. Le dessin du son sur le clip montre où sont les silences : la ligne y est plate.

## 3. Rendre la voix agréable

1. Clic droit sur l'en-tête de la piste `A1`, puis `ui:ctx.track.balanceVolume`. Tous les morceaux arrivent au même niveau, même si quelqu'un s'est éloigné du micro.
2. Ouvrez l'onglet `ui:library.tab.effects` et faites glisser `ui:inspector.audioFx.voice` sur l'en-tête de `A1`. La voix devient plus claire, sur toute la piste.
3. Réécoutez au casque.

**Elle paraît agressive ?** Appuyez sur la baguette dans l'en-tête de `A1` et baissez la force de l'effet.

## 4. Couvrir les coupes avec d'autres plans

Un plan de ce dont on parle cache le saut d'une coupe, et réveille le spectateur.

1. Ajoutez une piste avec `ui:timeline.addVideoTrack`, sous la timeline. Si elle n'est pas tout en haut, ouvrez les options de son en-tête et choisissez `ui:track.moveUp`.
2. Faites glisser un plan de la bibliothèque sur cette piste, au-dessus de la coupe à cacher. L'interview disparaît derrière, la voix continue.
3. Le plan apporte son propre son. Cliquez dessus, prenez `ui:menu.clip/menu.clip.unlink`, puis cliquez sur son audio seul et appuyez sur `key:del`.
4. Pour le raccourcir, cliquez sur le plan à l'endroit exact où il doit finir, puis appuyez sur `key:]`.

Trois à cinq secondes suffisent pour chaque plan.

## 5. Poser la musique

1. Faites glisser la musique de la bibliothèque sous la dernière piste, tout au début. Une nouvelle piste se crée pour elle.
2. Cliquez dessus. Dans l'inspecteur, cliquez sur la valeur de `ui:inspector.volume`, tapez `-18` et appuyez sur `key:enter`.
3. La musique est encore sélectionnée. Appuyez sur `key:home`, puis sur `key:ctrl+right` jusqu'à la fin de l'interview.
4. Appuyez sur `key:]`. La musique s'arrête avec l'interview.
5. Faites glisser la poignée de son coin supérieur droit vers la gauche, sur deux secondes : elle s'éteint en douceur.

Vous devez suivre chaque mot sans effort. Si vous tendez l'oreille, baissez encore la musique de 3 dB.

## 6. Exporter

1. Appuyez sur `key:ctrl+E`.
2. Pour une vidéo, choisissez un préréglage de `ui:export.group.social`. Pour un podcast, `ui:export.group.audio` et la version 192.
3. Laissez `ui:export.normalize` coché : votre épisode sera aussi fort que les autres.
4. Appuyez sur le bouton du bas.

## Pour aller plus loin

- Ajouter des sous-titres, comme dans le [tutoriel précédent](../tutorial-short/#6-ajouter-les-sous-titres).
- Baisser la musique seulement quand quelqu'un parle : [Baisser une musique sous une voix](../audio/#baisser-une-musique-sous-une-voix).
- Confier la suite à un professionnel : [Passer le montage à un monteur](../handoff/).
