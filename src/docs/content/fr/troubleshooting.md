---
title: Résoudre un problème
nav: Dépannage
description: "Tous les messages que SelfCut peut afficher et ce qu'il faut faire, plus la lecture saccadée, le son absent, un fichier introuvable ou un export qui échoue."
---

Un message s'affiche et vous ne savez pas ce qu'il attend de vous ? Cherchez ses premiers mots sur cette page avec `key:ctrl+F`.

## L'éditeur ne s'ouvre pas

| Message | Que faire |
| --- | --- |
| `msg:unsupported.title` | Votre navigateur est trop ancien ou ne sait pas travailler la vidéo. Mettez à jour Chrome ou Edge, ou utilisez Safari 16.4 et plus |
| `msg:errors.app.staleBuild` | Rechargez la page. Votre projet est enregistré |

## La lecture saccade

1. Baissez `ui:preview.quality.title` dans l'aperçu. L'export garde sa pleine qualité.
2. Cherchez ce bandeau, la cause la plus fréquente : `msg:gpu.softwareRendering` Dans Chrome et Edge, le réglage se trouve sous Système et parle d'accélération graphique.
3. Fermez les autres onglets qui lisent de la vidéo.

## Un clip n'a pas de son

- La piste est-elle muette, ou une autre est-elle en solo ?
- Le volume de l'aperçu, en haut à droite, est-il coupé ?
- Le clip porte-t-il une rampe de vitesse ? Elle coupe le son.
- L'onglet `ui:library.tab.media` propose-t-il `ui:library.audio.activate` ? La piste doit d'abord être [convertie](../import/#une-piste-audio-à-activer).

`msg:errors.audio.outOfMemory`

Le fichier est très long. Fermer les autres onglets suffit en général. Sinon, découpez la vidéo en fichiers plus courts avant de l'importer.

`msg:errors.volume.balance.none` Les clips sélectionnés n'ont pas de son, ou un silence. `msg:errors.volume.balance.failed` Recommencez avec moins de clips.

## Quand un fichier n'arrive pas

| Message | Que faire |
| --- | --- |
| `msg:errors.media.unsupportedFormat` | SelfCut ne connaît pas ce type de fichier. Voyez les [formats acceptés](../import/#formats-acceptés) |
| `msg:errors.media.importFailed` | Le fichier est abîmé ou incomplet. Vérifiez qu'il se lit ailleurs, puis recopiez-le depuis la caméra ou le téléphone |
| `msg:errors.media.noTrack` | Le fichier porte le nom d'une vidéo mais ne contient ni image ni son |
| `msg:errors.media.invalidDuration` | L'enregistrement a sans doute été interrompu. Ouvrez-le dans un autre lecteur et enregistrez-le de nouveau |
| `msg:errors.media.converterUnavailable` | Vérifiez votre connexion et importez de nouveau : ce format demande un outil téléchargé la première fois |
| `msg:errors.media.noCues` | Le fichier de sous-titres est vide, ou ses temps sont illisibles. Ouvrez-le dans un éditeur de texte pour vérifier |

## Une vidéo arrive sans image

Votre navigateur ne sait pas lire ce type d'image. Le message commence comme `msg:errors.media.videoAudioOnly` ou `msg:errors.media.undecodableVideo`

Essayez un autre navigateur, ou convertissez la vidéo en H.264 avant de l'importer. Le Companion, facultatif, peut aussi [la convertir pour vous](../native-formats/).

## Une piste ne se convertit pas

`msg:errors.media.transcodeFailed` ou `msg:errors.media.subtitleFailed` veut dire que la conversion s'est arrêtée avant la fin. Fermez d'autres onglets pour libérer de la mémoire et recommencez. Si elle échoue deux fois, la piste est abîmée dans le fichier.

Pour des sous-titres marqués `ui:library.subtitles.bitmap`, aucune conversion n'est possible : ce sont des photos de texte. Cherchez un fichier `.srt` de la même vidéo.

## Une source est déconnectée

L'aperçu affiche `msg:preview.disconnected`, et un bandeau dit l'une de ces choses :

- `msg:restore.disconnected_other` Le fichier a été déplacé, renommé ou supprimé. Voyez [Reconnecter des fichiers](../projects/#reconnecter-des-fichiers).
- `msg:restore.linked.needsAccess_other` Le fichier est à sa place, mais le navigateur veut de nouveau votre accord. Voyez [Autoriser l'accès après un redémarrage](../projects/#autoriser-laccès-après-un-redémarrage).
- `msg:storage.folder.denied` Répondez oui cette fois, ou branchez le disque externe qui contient le dossier.

## Votre travail ne s'enregistre plus

`msg:errors.persistence.saveFailed`

1. Appuyez sur `ui:save.failing.action`, ou sur `key:ctrl+S`, pour mettre le projet dans un fichier.
2. [Libérez de la place](../projects/#libérer-de-la-place).
3. Vérifiez que vous n'êtes pas dans une fenêtre de navigation privée.

`msg:errors.project.saveFailed` L'endroit choisi a refusé le fichier. Enregistrez-le dans un autre dossier.

## La transcription est mauvaise

Choisissez la langue à la main et prenez un modèle plus gros. Les autres pistes sont dans [Ajouter des sous-titres](../subtitles/#obtenir-un-meilleur-résultat).

| Message | Que faire |
| --- | --- |
| `msg:errors.captions.download` | Vérifiez votre connexion, puis appuyez de nouveau sur le bouton. Un réseau d'entreprise ou d'école peut bloquer le téléchargement |
| `msg:errors.captions.storage` | [Libérez de la place](../projects/#libérer-de-la-place), ou prenez un modèle plus petit |
| `msg:errors.captions.failed` | Rechargez la page et prenez un modèle plus petit |
| `msg:subtitles.noSpeech` | Le clip ne contient pas de voix, ou elle est très faible. Vérifiez la piste audio |
| `msg:errors.subtitles.empty` | Il n'y a pas encore de texte sur la timeline |
| `msg:errors.subtitles.exportFailed` | Enregistrez le fichier dans un autre dossier |

## Un preset ou un look est refusé

- `msg:errors.preset.invalidFile` Choisissez un fichier `.sfx` produit par SelfCut.
- `msg:errors.preset.futureVersion` Rechargez la page pour obtenir la dernière version.
- `msg:errors.preset.saveFailed` Enregistrez-le dans un autre dossier.
- `msg:preset.rejected` Il contient des réglages d'image et votre clip n'a que du son, ou l'inverse.
- `msg:track.fx.rejected` Un effet audio va sur une piste audio, un effet vidéo sur une piste vidéo. Les zooms ne vont que sur un clip.
- `msg:errors.lut.invalid` Choisissez un fichier `.cube`. Les autres types de looks ne sont pas lus.
- `msg:errors.lut.unreadable` Le fichier a bougé, ou son téléchargement n'est pas terminé.

## L'export est lent ou s'arrête

- Vérifiez l'accélération graphique, comme pour la lecture.
- Essayez une définition plus basse, ou un préréglage H.264 plutôt que H.265 ou AV1.
- Libérez de l'espace disque : un export 4K peut peser plusieurs gigaoctets.
- Exportez une région courte pour savoir si le problème vient d'un passage précis.

| Message | Que faire |
| --- | --- |
| `msg:errors.export.emptyProject` | Placez au moins un clip sur la timeline |
| `msg:errors.export.emptyRegion` | Effacez la région d'un clic sur la barre en haut de la timeline, ou délimitez-la de nouveau |
| `msg:errors.export.noAudibleAudio` | Tout est muet, ou il n'y a aucun son |
| `msg:errors.export.disconnectedSources` | [Reconnectez les fichiers](../projects/#reconnecter-des-fichiers) |
| `msg:errors.export.storageTooSmall` | Libérez de la place sur le disque, ou exportez en 1080p |
| `msg:errors.export.storageFull` | De même : le fichier est devenu plus gros que prévu |
| `msg:errors.export.tooLargeForMemory` | Utilisez Chrome ou Edge, ou exportez en plusieurs régions |
| `msg:errors.export.videoEncoderUnsupported` | Choisissez 1080p plutôt que 4K, ou changez de navigateur |
| `msg:errors.export.encoderStalled` | Rechargez d'abord la page : cela suffit souvent |
| `msg:errors.export.audioMixFailed` | Fermez les autres onglets et exportez de nouveau |
| `msg:errors.handoff.tooLarge` | Décochez la case et envoyez les rushes à part |

Si le message dit seulement que l'export a échoué, ou que le navigateur a refusé de copier quelque chose, rechargez la page et exportez de nouveau. Votre projet est enregistré. Si cela recommence, [signalez-le](../troubleshooting/#signaler-un-problème).

`msg:errors.export.canceled` Vous l'avez arrêté vous-même : il n'y a rien à réparer.

## Le Companion ne se connecte pas

Vérifiez d'abord qu'il est installé : ouvrez vous-même SelfCut Companion, son icône est alors près de l'horloge, ou dans la barre des menus sur un Mac.

- « `ui:companion.phase.blocked` » : cliquez sur l'icône à gauche de l'adresse, ouvrez les paramètres du site et autorisez l'accès au réseau local ou aux applications de cet appareil. Appuyez ensuite sur `ui:companion.retry`.
- Le navigateur ne propose plus de l'ouvrir : ouvrez SelfCut Companion vous-même, comme une autre application, puis appuyez de nouveau sur `ui:companion.connect`.
- « `ui:companion.phase.incompatible` » : quittez le Companion depuis son icône, rechargez SelfCut et connectez-vous de nouveau.
- Vous utilisez Safari : il n'autorise pas cette connexion. Prenez Chrome ou Edge.

En attendant, tout le reste de SelfCut fonctionne comme d'habitude.

## Le ProRes et le DNxHR n'apparaissent pas

Ils demandent ffmpeg, un outil gratuit. [Installez-le](../native-formats/), puis ouvrez de nouveau `ui:menu.edit/menu.edit.companion`. Les deux formats qui passent par la puce graphique n'apparaissent que si la vôtre sait les produire.

## Un agent ne peut pas travailler sur un projet

- Il ne voit pas le projet que vous avez ouvert : vérifiez que le Companion est connecté, et que `ui:companion.access` n'est pas sur `ui:companion.access.off`.
- Il le voit mais ne peut pas le modifier : le réglage est sur `ui:companion.access.view`.
- Il n'arrive pas à ouvrir un fichier de projet de son côté : il faut Chrome, Edge ou Brave sur votre ordinateur.
- Il ne trouve pas vos vidéos : mettez-les dans votre dossier d'utilisateur, hors des dossiers cachés.

## Retrouver un projet modifié par un agent

Dans le projet que vous avez ouvert, appuyez sur `key:ctrl+Z` jusqu'à revenir où vous en étiez.

Pour un fichier de projet, le Companion a gardé une copie d'avant le premier changement de l'agent. Ouvrez ce dossier et cherchez le nom de votre projet :

| Système | Dossier |
| --- | --- |
| Windows | `%LOCALAPPDATA%\SelfCut Companion\backups` |
| macOS | `~/Library/Application Support/SelfCut Companion/backups` |
| Linux | `~/.local/state/selfcut-companion/backups` |

Sous Windows, collez cette ligne dans la barre d'adresse de l'Explorateur de fichiers. Sur un Mac, utilisez Aller, Aller au dossier dans le Finder.

## Une erreur inattendue

Un message qui commence par `msg:errors.app.unexpected` n'arrête pas votre travail. Enregistrez avec `key:ctrl+S`, puis rechargez la page si quelque chose se comporte bizarrement.

Si l'éditeur s'interrompt, utilisez `ui:crash.save` avant toute autre chose. Votre projet est encore en mémoire.

1. `ui:crash.retry` le ramène souvent.
2. Sinon, `ui:crash.reload`.
3. S'il s'arrête encore sur le même projet, ouvrez la copie que vous venez d'enregistrer.

## Signaler un problème

Ouvrez un ticket sur [GitHub](https://github.com/Alegzandr/selfcut/issues) avec votre navigateur, sa version, le message exact et ce que vous faisiez. Ne joignez pas de vidéo personnelle : la page est publique.
