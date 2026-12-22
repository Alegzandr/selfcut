---
title: Résoudre un problème
nav: Dépannage
description: "Lecture saccadée, son absent, fichier introuvable, export qui échoue : par où commencer."
---

## L'éditeur ne s'ouvre pas

SelfCut demande un navigateur récent. Mettez à jour Chrome ou Edge, ou utilisez Safari 16.4 et plus.

## La lecture saccade

1. Baissez `ui:preview.quality.title` dans l'aperçu. L'export garde sa pleine qualité.
2. Si un bandeau signale que l'accélération graphique est désactivée, activez-la dans les paramètres du navigateur, puis rechargez la page. C'est la cause la plus fréquente.
3. Fermez les autres onglets qui lisent de la vidéo.

## Un clip n'a pas de son

- La piste est-elle muette, ou une autre est-elle en solo ?
- Le clip porte-t-il une rampe de vitesse ? Elle coupe le son.
- L'onglet `ui:library.tab.media` propose-t-il `ui:library.audio.activate` ? La piste doit d'abord être [convertie](../import/).

## Une source est déconnectée

Le fichier a été déplacé, renommé, ou le navigateur a perdu le droit de le lire. Voyez [Reconnecter des fichiers](../projects/).

## Une vidéo arrive sans image

Votre navigateur ne sait pas lire ce type d'image. Essayez un autre navigateur, ou convertissez la vidéo en H.264 avant de l'importer. Le Companion, facultatif, peut aussi [la convertir pour vous](../native-formats/).

## La transcription est mauvaise

Choisissez la langue à la main et prenez un modèle plus gros. Les autres pistes sont dans [Ajouter des sous-titres](../subtitles/).

## L'export est lent ou s'arrête

- Vérifiez l'accélération graphique, comme pour la lecture.
- Essayez une définition plus basse, ou un préréglage H.264 plutôt que H.265 ou AV1.
- Libérez de l'espace disque : un export 4K peut peser plusieurs gigaoctets.
- Exportez une région courte pour savoir si le problème vient d'un passage précis.

## Le Companion ne se connecte pas

Vérifiez d'abord qu'il est installé : son icône est près de l'horloge, ou dans la barre des menus sur un Mac.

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

Si l'éditeur s'interrompt, utilisez `ui:crash.save` avant de recharger. Votre projet est encore en mémoire.

## Signaler un problème

Ouvrez un ticket sur [GitHub](https://github.com/Alegzandr/selfcut/issues) avec votre navigateur, sa version et ce que vous faisiez. Ne joignez pas de vidéo personnelle : la page est publique.
