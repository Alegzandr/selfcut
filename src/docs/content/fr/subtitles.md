---
title: Ajouter des sous-titres
nav: Les sous-titres
description: Transcrire une voix automatiquement, corriger, mettre en forme, importer et exporter des fichiers SRT.
---

## Générer automatiquement

1. Sélectionnez un ou plusieurs clips où l'on parle.
2. Choisissez `ui:menu.clip/menu.clip.captions`, ou ouvrez l'onglet `ui:inspector.tab.subtitles` de l'inspecteur.
3. Indiquez la langue parlée.
4. Lancez `ui:subtitles.generate`.

Chaque phrase devient un clip de texte, calé sur la voix.

La transcription tourne sur votre machine. Le modèle se télécharge une fois depuis HuggingFace, puis reste dans le navigateur. Le son n'est envoyé nulle part.

## Choisir le modèle

| Modèle | Téléchargement | À savoir |
| --- | --- | --- |
| Tiny | 155 Mo | Rapide, pour une voix très nette |
| Base | 290 Mo | Un cran plus précis |
| Small | 970 Mo | Un bon compromis |
| Large v3 turbo | environ 800 Mo | Le plus précis, demande l'accélération graphique |

SelfCut analyse votre machine et indique ce qu'elle peut faire tourner. Sur un téléphone, seuls les modèles légers sont proposés, dans une version plus petite, et seulement si l'appareil en est capable.

## Obtenir un meilleur résultat

- **Choisissez la langue vous-même.** La détection automatique peut se tromper sur un son difficile, et toute la transcription s'en ressent.
- **Prenez un modèle plus gros.** C'est ce qui change le plus le résultat.
- **Laissez `ui:subtitles.enhance` désactivé**, sauf pour une prise vraiment trop faible ou trop sourde. Sur un son correct, il fait perdre en précision.
- Si votre source a plusieurs pistes, sélectionnez celle de la voix dans `ui:subtitles.audioTrack`.

Relancer une transcription sur un passage déjà sous-titré propose de remplacer l'ancienne.

## Corriger et mettre en forme

L'onglet `ui:inspector.tab.subtitles` liste les répliques. Corrigez le texte sur place, et cliquez sur un temps pour recaler la réplique.

Les sous-titres sont des clips de texte comme les autres : sélectionnez-en plusieurs pour changer leur police, leur taille ou leur position en une fois. `ui:inspector.outline` et `ui:inspector.box` les gardent lisibles sur une image claire. Voyez [Titres et transitions](../titles-transitions/).

## Importer et exporter

- `ui:menu.file/menu.file.importSubtitles` lit les fichiers SRT, WebVTT, ASS et SSA. Une réplique donne un clip.
- `ui:menu.file/menu.file.exportSubtitles` écrit la liste en SRT ou en WebVTT, pour les plateformes qui acceptent un fichier séparé.

À l'export vidéo, les sous-titres visibles sur la timeline sont inscrits dans l'image. Pour livrer une vidéo sans texte avec un fichier SRT à côté, masquez leur piste avant d'exporter.
