---
title: Ajouter des sous-titres
nav: Les sous-titres
description: Transcrire une voix automatiquement, corriger, mettre en forme, importer et exporter des fichiers SRT.
---

## Générer automatiquement

![L'onglet Sous-titres : la langue, le bouton qui lance la transcription, puis la liste des répliques avec leurs temps. La réplique en cours s'affiche sur l'image.](/docs-images/fr/subtitles.webp)

1. Clic droit sur l'en-tête de la piste où l'on parle, puis `ui:ctx.track.captions`. Pour un seul clip, sélectionnez-le et prenez `ui:menu.clip/menu.clip.captions`.
2. Dans l'onglet `ui:inspector.tab.subtitles`, réglez `ui:subtitles.language`.
3. Appuyez sur `ui:subtitles.generate`.

Chaque phrase devient un clip de texte, calé sur la voix, sur une piste à part au-dessus des images. Vous pouvez continuer à monter pendant ce temps, et tout arrêter avec la croix à côté de la barre de progression.

La transcription tourne sur votre machine. Le modèle se télécharge la première fois, ce qui peut prendre quelques minutes, puis reste dans le navigateur. Le son n'est envoyé nulle part.

> Sélectionnez l'image **ou** son audio, pas les deux : un passage sélectionné deux fois est transcrit deux fois.

## Choisir le modèle

Le modèle est ce qui écoute et écrit. `ui:menu.edit/menu.edit.preferences`, onglet `ui:preferences.tab.captions`, permet d'en choisir un, de le télécharger à l'avance ou de le supprimer.

| Modèle | Téléchargement | À savoir |
| --- | --- | --- |
| Tiny | 155 Mo | Rapide, pour une voix très nette |
| Base | 290 Mo | Un cran plus précis |
| Small | 970 Mo | Un bon compromis |
| Large v3 turbo | environ 800 Mo | Le plus précis, demande l'accélération graphique |

SelfCut analyse votre machine et note chaque modèle : `ui:captions.models.fit.recommended`, `ui:captions.models.fit.usable`, `ui:captions.models.fit.slow` ou `ui:captions.models.fit.unsupported`. Sur un téléphone, seuls les modèles légers sont proposés, dans une version plus petite, et seulement si l'appareil en est capable.

## Obtenir un meilleur résultat

- **Choisissez la langue vous-même.** La détection automatique peut se tromper sur un son difficile, et toute la transcription s'en ressent.
- **Prenez un modèle plus gros.** C'est ce qui change le plus le résultat.
- **Laissez `ui:subtitles.enhance` désactivé**, sauf pour une prise vraiment trop faible ou trop sourde. Sur un son correct, il fait perdre en précision.
- Si votre source a plusieurs pistes, sélectionnez celle de la voix dans `ui:subtitles.audioTrack`.

Relancer une transcription sur un passage déjà sous-titré propose de remplacer l'ancienne.

**`ui:subtitles.noSpeech` ?** Le clip contient de la musique ou du silence, la piste audio choisie n'est pas la bonne, ou la voix est très faible. Monter le volume du clip n'y change rien : essayez `ui:subtitles.enhance`.

## Corriger et mettre en forme

L'onglet `ui:inspector.tab.subtitles` liste les répliques, dans l'ordre.

- **Corriger** : cliquez sur le texte et écrivez.
- **Recaler** : cliquez sur le temps de début ou de fin et tapez-en un autre, ou faites glisser les bords du clip sur la timeline.
- **Aller à une réplique** : cliquez dessus, la tête de lecture suit.
- **Supprimer** : la corbeille sur la réplique, `ui:subtitles.delete`.
- **Couper une réplique trop longue** : placez la tête de lecture dedans et appuyez sur `key:S`, puis corrigez chaque moitié.
- **En ajouter une à la main** : `key:T` au bon moment.

Pour changer l'aspect de **toutes à la fois**, sélectionnez-les sur la timeline avec `key:dragBackground`, puis changez une seule fois la police, la taille ou la position dans l'onglet `ui:inspector.tab.clip`. `ui:inspector.outline` et `ui:inspector.box` les gardent lisibles sur une image claire. Tous les réglages de texte sont dans [Titres et transitions](../titles-transitions/#mettre-en-forme-un-texte).

Sur une vidéo verticale, les sous-titres sont placés au-dessus de la zone que TikTok, Reels et Shorts recouvrent de leurs boutons. Activez `ui:menu.view/preview.guides.social` si vous les déplacez.

## Importer et exporter

- `ui:menu.file/menu.file.importSubtitles` lit les fichiers SRT, WebVTT, ASS et SSA. Une réplique donne un clip.
- `ui:menu.file/menu.file.exportSubtitles` écrit la liste en SRT ou en WebVTT, pour les plateformes qui acceptent un fichier séparé.

À l'export vidéo, les sous-titres visibles sur la timeline sont inscrits dans l'image. Pour livrer une vidéo sans texte avec un fichier SRT à côté, masquez leur piste avant d'exporter : `ui:track.hide`.

Si une vidéo contient déjà des sous-titres, voyez [Des sous-titres dans le fichier](../import/#des-sous-titres-dans-le-fichier).
