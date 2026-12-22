---
title: Passer le montage à un monteur
nav: Vers Premiere ou Resolve
description: Préparer un dossier avec la timeline, le son et les rushes pour Premiere Pro ou DaVinci Resolve.
---

Vous dégrossissez dans SelfCut et quelqu'un d'autre termine ? Ouvrez l'export avec `key:ctrl+E`, puis choisissez `ui:export.door.handoff`.

## Le dossier de montage

Choisissez `ui:handoff.folder.label`, puis appuyez sur `ui:handoff.cta`. Vous obtenez une archive ZIP qui contient :

- **la timeline**, avec les coupes, les pistes, les vitesses et les niveaux,
- **un fichier WAV par piste audio**, en 24 bits et 48 kHz, tous calés sur le début,
- **les rushes** utilisés,
- **un fichier LISEZMOI** qui résume tout cela pour la personne qui le reçoit.

Si votre monteur a déjà les fichiers d'origine, décochez `ui:handoff.includeRushes`. La timeline les retrouvera par leur nom. Faites de même si vous lisez `msg:errors.handoff.tooLarge`

Pour ne transmettre qu'un passage, [délimitez d'abord une région](../export/#nexporter-quun-passage).

## L'ouvrir

Décompressez d'abord l'archive.

- **Premiere Pro** : menu Fichier, Importer, puis le fichier `.xml`.
- **DaVinci Resolve** : menu Fichier, Importer, Timeline, puis le fichier `.xml`.

Quand le logiciel demande les médias, indiquez-lui un fichier dans le dossier des rushes. Les autres suivent.

**Un clip reste hors ligne ?** Son fichier a été renommé après l'export. Rendez-lui son nom d'origine : c'est ainsi que la timeline le reconnaît.

## Ce qui ne passe pas

Tout ne se transmet pas d'un logiciel à l'autre. N'y figurent pas :

- les titres, les couleurs et les formes,
- les clips qui portent une rampe de vitesse,
- le cadrage, les couleurs, les effets, les zones et les transitions.

Exportez un master vidéo en complément pour que votre monteur voie le résultat attendu.

## Le son reste brut

De ce côté de l'export, rien n'est normalisé : les volumes sont ceux de la timeline. Le mixage final revient à votre monteur.

## Les masters vidéo

Pour une image à réétalonner ou à remonter, `ui:export.group.handoff` propose des fichiers beaucoup plus lourds que ceux d'une mise en ligne :

- `ui:export.preset.ultra4k.label` pour l'archive et l'étalonnage,
- `ui:export.preset.master1080.label` pour un 1080p presque sans perte,
- `ui:export.preset.smooth120.label` pour conserver une cadence élevée et ralentir plus tard.

Si votre monteur demande du ProRes ou du DNxHR, le Companion, facultatif, les ajoute à cette liste. Voyez [Exports natifs](../native-formats/).
