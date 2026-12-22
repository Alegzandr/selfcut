---
title: Importer des médias
nav: Importer
description: Les formats acceptés, les façons d'ajouter des fichiers et quoi faire quand une piste audio reste muette.
---

## Ajouter des fichiers

Trois chemins, selon ce que vous voulez en faire :

- **Sur la timeline** : le fichier est importé et placé là où vous le lâchez. Plusieurs fichiers se suivent bout à bout.
- **Ailleurs dans la fenêtre** : le fichier rejoint l'onglet `ui:library.tab.media` et attend.
- `ui:menu.file/menu.file.import` : ouvre le sélecteur de fichiers.

Un fichier déjà présent dans la bibliothèque n'est pas importé deux fois.

## Formats acceptés

| Type | Formats |
| --- | --- |
| Vidéo | MP4, M4V, MOV, WebM, MKV, TS, MTS, M2TS, 3GP |
| Audio | MP3, WAV, M4A, AAC, OGG, Opus, FLAC, WebA |
| Image | PNG, JPEG, WebP, AVIF, BMP, SVG, GIF (première image seulement) |
| Sous-titres | SRT, WebVTT, ASS, SSA |

Une image dure cinq secondes par défaut et s'étire autant que vous voulez.

Deux fichiers `.mp4` ne se valent pas toujours : si votre navigateur ne sait pas lire l'image d'une vidéo, seul le son est importé, et un message vous prévient. Si vous utilisez le Companion, il [convertit le fichier](../native-formats/) à la place.

## Une vidéo et son audio

Une vidéo sonore donne un clip image et un clip par piste audio, liés entre eux. Ils se déplacent, se coupent et se suppriment ensemble. Pour les traiter séparément, `ui:menu.clip/menu.clip.unlink`.

## Une piste audio à activer

Certains formats de son, comme l'AC-3, l'E-AC-3 ou le DTS, fréquents dans les films, ne sont pas lus par les navigateurs. La piste apparaît alors dans l'onglet `ui:library.tab.media` avec un bouton `ui:library.audio.activate`, qui la convertit sur votre machine.

La première conversion télécharge un convertisseur de 32 Mo, puis lit tout le fichier. Sur un long enregistrement, comptez plusieurs minutes. Vous pouvez continuer à monter pendant ce temps.

## Des sous-titres dans le fichier

Si une vidéo contient des pistes de sous-titres, l'onglet `ui:library.tab.media` propose de les importer sous forme de clips. Les sous-titres en image, fréquents sur les disques, ne sont pas du texte et ne peuvent pas être convertis.

## Lien ou copie

Sur Chrome et Edge pour ordinateur, SelfCut lit vos fichiers là où ils sont, sans les dupliquer. Un gros tournage ne prend donc pas de place en plus, mais un fichier déplacé ou renommé doit être reconnecté. Les autres navigateurs gardent une copie dans leur propre stockage.

Le choix se fait dans `ui:menu.edit/menu.edit.preferences`, onglet `ui:preferences.tab.data`. Voyez [Projets et stockage](../projects/).
