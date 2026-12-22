---
title: Exports natifs et conversion
nav: Formats natifs
description: Exporter en ProRes et en DNxHR, utiliser votre puce graphique et importer les fichiers que le navigateur ne lit pas.
---

Cette page demande le [Companion local](../companion/), sur un ordinateur. Tout ce qui est décrit dans [Exporter une vidéo](../export/) fonctionne sans lui.

## Installer d'abord ffmpeg

Ces fonctions s'appuient sur ffmpeg, un outil gratuit que vous installez vous-même. Il donne accès aux formats ci-dessous et à la conversion des fichiers.

| Système | Que faire |
| --- | --- |
| Windows | Ouvrez l'application Terminal et collez `winget install ffmpeg` |
| macOS | Avec [Homebrew](https://brew.sh), collez `brew install ffmpeg` dans le Terminal |
| Linux | Installez ffmpeg depuis votre gestionnaire de logiciels |

Ouvrez ensuite `ui:menu.edit/menu.edit.companion`. La ligne `ui:companion.formats` montre ce que votre ordinateur sait écrire :

- Une liste de formats : tout est prêt.
- `ui:companion.formats.noFfmpeg`\
  Installez ffmpeg comme ci-dessus, puis fermez le panneau et rouvrez-le. Si le message reste, quittez le Companion depuis son icône et reconnectez-vous.
- `ui:companion.formats.none`\
  ffmpeg est là, mais ne sait écrire aucun de ces formats. Installez-le de nouveau comme ci-dessus, pour avoir une version complète.

## Quel format choisir

| Format | Quand le choisir |
| --- | --- |
| `ui:export.native.prores422hq.label` | Le master habituel pour Premiere Pro, DaVinci Resolve et Final Cut |
| `ui:export.native.dnxhr_hq.label` | Le même rôle, pour Avid |
| `ui:export.native.prores4444.label` | Pleine résolution des couleurs, pour l'incrustation et l'étalonnage poussé |
| `ui:export.native.hevc_hw.label` | Une vidéo finie, quand le navigateur est lent en H.265 |
| `ui:export.native.h264_hw.label` | Une vidéo finie, quand le navigateur est lent en H.264 |

Le ProRes et le DNxHR fonctionnent sur tous les ordinateurs. Leurs fichiers sont très volumineux. Les deux derniers dépendent de votre puce graphique : vous ne les voyez que si la vôtre en est capable.

## Exporter

1. Appuyez sur `key:ctrl+E`.
2. Pour le ProRes ou le DNxHR, choisissez `ui:export.door.handoff`. Pour les deux derniers, choisissez `ui:export.door.publish`, puis `ui:export.group.custom`.
3. Choisissez le format, puis la définition, de 720p à 4K.
4. Lancez l'export. Si le Companion n'est pas ouvert, vous voyez `ui:export.native.starting` pendant que SelfCut l'ouvre.
5. Gardez l'onglet ouvert jusqu'à la fin : c'est toujours lui qui fabrique l'image.

L'image et le son sont les mêmes que pour tout autre export. `ui:export.cancel` arrête le rendu et ne laisse pas de fichier inachevé.

Les formats apparaissent une fois que SelfCut a été connecté au Companion. Avant cela, une ligne les remplace, avec un lien vers le panneau : `ui:export.native.quiet`

## Si l'export s'arrête

- `ui:export.native.unavailable`\
  Ouvrez vous-même le Companion, puis relancez l'export.
- `ui:export.native.lost`\
  Il a été fermé pendant le rendu. Relancez l'export.
- Si le message dit que le Companion n'a pas pu terminer le fichier, il donne aussi la raison. La plus fréquente est un disque plein : quelques minutes de ProRes en 4K prennent des dizaines de gigaoctets.
- `ui:export.native.revealFailed`\
  Ouvrez le dossier depuis l'icône du Companion, avec **Open renders folder**.

Dans tous les cas, votre projet est intact et les autres formats de la liste fonctionnent.

## Où va le fichier

Dans le dossier `SelfCut/Renders`, dans votre dossier de vidéos. À la fin de l'export, `ui:export.native.reveal` vous y amène. Un fichier n'est jamais remplacé : si le nom est pris, le nouveau reçoit un numéro.

## Importer ce que le navigateur ne lit pas

Vous n'avez rien à faire. Quand SelfCut ne peut pas lire l'image d'un fichier, un rush en ProRes par exemple, le Companion le convertit pendant l'import. Un message avec le nom du fichier et un pourcentage montre l'avancement. `ui:companion.cancel` arrête la conversion, et le fichier est alors importé comme s'il n'y avait pas de Companion.

Le navigateur essaie d'abord seul, ce qui peut prendre un moment la première fois. Un long fichier peut demander plusieurs minutes.

Votre projet reçoit une copie faite pour monter. Votre fichier d'origine ne change pas, mais l'export part de la copie. Pour le meilleur master possible, donnez à votre monteur [le dossier de montage](../handoff/) et vos fichiers d'origine.

Si le fichier arrive quand même sans son image, vérifiez que le Companion est connecté et que ffmpeg est installé. Si les deux sont en ordre, le fichier est sans doute abîmé ou protégé : essayez de le lire dans un autre logiciel.
