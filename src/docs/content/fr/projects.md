---
title: Projets et stockage
description: Où vit votre travail, comment en garder une copie et comment retrouver un fichier déplacé.
---

## L'enregistrement automatique

Votre projet s'enregistre dans le navigateur au fur et à mesure. Fermez l'onglet, revenez plus tard : il est là.

`ui:menu.file/menu.file.projects` liste tous vos projets, pour en changer, les renommer ou les supprimer.

> Ces projets n'existent que dans ce navigateur, sur cet appareil. Effacer les données du site les supprime, et une fenêtre de navigation privée les oublie à sa fermeture.

## Garder une copie

`ui:menu.file/menu.file.save`, ou `key:ctrl+S`, écrit un fichier `.selfcut`. Il contient le montage, pas les médias, et reste donc léger. Rangez-le à côté de vos rushes.

Pour l'ouvrir sur une autre machine, prenez `ui:menu.file/menu.file.open`, puis reconnectez les fichiers comme indiqué ci-dessous.

## Reconnecter des fichiers

Un fichier déplacé, renommé ou absent apparaît comme `ui:library.disconnected`. Le montage reste intact, seule l'image manque.

- `ui:restore.reconnectFolder` : choisissez un dossier, SelfCut y retrouve les fichiers par leur nom.
- `ui:restore.reconnect` : désignez-les un par un.

Si le nouveau fichier est plus court que l'original, les clips qui en dépendent sont raccourcis. SelfCut vous prévient avant.

## Autoriser l'accès après un redémarrage

Quand vos médias sont liés plutôt que copiés, le navigateur peut redemander votre accord après un redémarrage. `ui:restore.linked.grantFolder` règle la question pour tous les fichiers d'un dossier.

## Choisir où vont les médias

`ui:menu.edit/menu.edit.preferences`, onglet `ui:preferences.tab.data` :

- `ui:preferences.data.mode.link` : vos fichiers sont lus là où ils sont. Aucune place perdue.
- `ui:preferences.data.mode.copy` : SelfCut garde son propre exemplaire. Vous pouvez déplacer l'original sans conséquence.
- `ui:preferences.data.location.choose` : les copies vont dans le dossier de votre choix, par exemple sur un disque externe.

Ces options demandent Chrome, Edge ou un navigateur de la même famille, comme Brave ou Opera.

## Libérer de la place

Le même onglet détaille l'espace utilisé. `ui:preferences.data.reset.button` efface tout ce que SelfCut a stocké. C'est définitif, mais vos fichiers d'origine ne sont jamais touchés.

## Hors connexion

Après une première visite, l'éditeur s'ouvre sans réseau. Seuls les éléments à télécharger, comme un modèle de transcription ou le convertisseur audio, demandent une connexion la première fois.
