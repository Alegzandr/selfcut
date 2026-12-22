---
title: Résoudre un problème
nav: Dépannage
description: "Lecture saccadée, son absent, fichier introuvable, export qui échoue : par où commencer."
---

## L'éditeur ne s'ouvre pas

SelfCut a besoin d'une fonction récente des navigateurs, WebCodecs. Mettez à jour Chrome ou Edge, ou utilisez Safari 16.4 et plus.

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

Le navigateur ne sait pas décoder son codec. Le message d'import donne son nom. Essayez un autre navigateur, ou convertissez la vidéo en H.264 avant de l'importer.

## La transcription est mauvaise

Choisissez la langue à la main et prenez un modèle plus gros. Les autres pistes sont dans [Ajouter des sous-titres](../subtitles/).

## L'export est lent ou s'arrête

- Vérifiez l'accélération graphique, comme pour la lecture.
- Essayez une définition plus basse, ou un préréglage H.264 plutôt que H.265 ou AV1.
- Libérez de l'espace disque : un export 4K peut peser plusieurs gigaoctets.
- Exportez une région courte pour savoir si le problème vient d'un passage précis.

## Une erreur inattendue

Si l'éditeur s'interrompt, utilisez `ui:crash.save` avant de recharger. Votre projet est encore en mémoire.

## Signaler un problème

Ouvrez un ticket sur [GitHub](https://github.com/Alegzandr/selfcut/issues) avec votre navigateur, sa version et ce que vous faisiez. Ne joignez pas de vidéo personnelle : la page est publique.
