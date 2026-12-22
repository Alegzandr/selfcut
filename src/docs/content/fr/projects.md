---
title: Projets et stockage
description: Où vit votre travail, comment en garder une copie, changer de machine et retrouver un fichier déplacé.
---

## L'enregistrement automatique

Votre projet s'enregistre dans le navigateur au fur et à mesure. Fermez l'onglet, revenez plus tard : il est là, au même endroit.

> Ces projets n'existent que dans ce navigateur, sur cet appareil. Effacer les données du site les supprime, et une fenêtre de navigation privée les oublie à sa fermeture.

**`msg:save.failing.message`** Le navigateur n'a plus de place, ou refuse d'écrire. Appuyez tout de suite sur `ui:save.failing.action`, puis [libérez de la place](../projects/#libérer-de-la-place).

## Plusieurs projets

`ui:menu.file/menu.file.projects` liste tous vos projets.

- **En ouvrir un** : cliquez dessus. Celui qui est à l'écran porte la mention `ui:projects.currentBadge`.
- **Renommer** : le crayon, `ui:projects.rename`. Un nom par vidéo évite une liste de `ui:projects.untitled`.
- **Supprimer** : la corbeille, `ui:projects.delete`. Un message demande confirmation. Le projet et ses médias quittent le navigateur, vos fichiers d'origine ne bougent pas.
- **En commencer un autre** : `ui:projects.new`, ou `ui:menu.file/menu.file.new`. Le précédent reste dans la liste.

Pour faire une variante d'un montage, une version courte par exemple, enregistrez-le dans un fichier avec `ui:menu.file/menu.file.saveAs`, puis ouvrez ce fichier : vous aurez deux projets indépendants.

## Garder une copie

`ui:menu.file/menu.file.save`, ou `key:ctrl+S`, écrit un fichier `.selfcut`. Il contient le montage, pas les médias, et reste donc léger. Rangez-le à côté de vos rushes.

- Le `key:ctrl+S` suivant met à jour le même fichier.
- `ui:menu.file/menu.file.saveAs`, ou `key:ctrl+shift+S`, en écrit un autre.

C'est la meilleure protection pour un projet qui compte : un fichier ne disparaît pas avec les données du navigateur.

## Changer de machine

1. Enregistrez le projet avec `key:ctrl+S`.
2. Copiez le fichier `.selfcut` et vos rushes sur l'autre machine.
3. Là-bas, ouvrez SelfCut et prenez `ui:menu.file/menu.file.open`, ou `key:ctrl+O`.
4. Les médias apparaissent déconnectés. Appuyez sur `ui:restore.reconnectFolder` et choisissez le dossier des rushes.

**`msg:errors.project.invalidFile`** Le fichier est abîmé, ou n'est pas un projet SelfCut. Essayez une autre copie.

**`msg:errors.project.futureVersion`** La page que vous avez ouverte est ancienne. Rechargez-la pour obtenir la dernière version.

## Reconnecter des fichiers

Un fichier déplacé, renommé ou absent apparaît comme `ui:library.disconnected`. Le montage reste intact, seule l'image manque.

- `ui:restore.reconnectFolder` : choisissez un dossier, SelfCut y retrouve les fichiers par leur nom.
- `ui:restore.reconnect` : désignez-les un par un.
- Pour un seul fichier : clic droit sur sa carte dans l'onglet `ui:library.tab.media`, puis `ui:library.reconnect`.

Si le nouveau fichier est plus court que l'original, ou d'un autre type, SelfCut vous prévient avant de le remplacer. Les clips qui en dépendent peuvent être raccourcis.

Le même menu contient `ui:library.replaceSource`, pour échanger un plan contre une meilleure version de lui-même sans toucher au montage.

## Autoriser l'accès après un redémarrage

Quand vos médias sont liés plutôt que copiés, le navigateur peut redemander votre accord après un redémarrage. `ui:restore.linked.grantFolder` règle la question pour tous les fichiers d'un dossier.

- `msg:restore.linked.denied` Vous avez répondu non, ou fermé la question.
- `msg:restore.linked.folderNoMatch` Choisissez le dossier où se trouvent vraiment les fichiers, ou celui qui le contient.
- `msg:storage.folder.banner` Appuyez sur `ui:storage.folder.allow` : c'est le dossier que vous avez choisi pour les copies.

## Choisir où vont les médias

`ui:menu.edit/menu.edit.preferences`, onglet `ui:preferences.tab.data`, règle ce que deviennent les fichiers importés.

`ui:preferences.data.mode` propose deux façons de faire :

| | `ui:preferences.data.mode.link` | `ui:preferences.data.mode.copy` |
| --- | --- | --- |
| Place sur le disque | Aucune | Autant que vos rushes |
| Si vous déplacez l'original | Il faut le reconnecter | Rien ne se passe |
| Après un redémarrage | Le navigateur peut demander votre accord | Rien à faire |

`ui:preferences.data.location` décide de l'endroit où vont les copies. `ui:preferences.data.location.choose` désigne un dossier, sur un disque externe par exemple, et `ui:preferences.data.location.revert` revient à `ui:preferences.data.location.browser`. S'il existe déjà des copies, `ui:preferences.data.location.move` les emmène.

Ces options demandent Chrome, Edge ou un navigateur de la même famille, comme Brave ou Opera.

## Libérer de la place

La partie `ui:preferences.data.usage` du même onglet montre ce qui prend de la place. Du plus doux au plus radical :

1. Supprimez les projets terminés depuis `ui:menu.file/menu.file.projects`.
2. Supprimez les modèles de transcription qui ne servent plus, depuis l'onglet `ui:preferences.tab.captions`.
3. Passez à `ui:preferences.data.mode.link` pour les prochains imports.
4. `ui:preferences.data.reset.button` efface tout ce que SelfCut a stocké : projets, médias et réglages. Vous pouvez garder les modèles de transcription. C'est définitif, mais vos fichiers d'origine ne sont jamais touchés.

**`msg:preferences.data.reset.blocked`**

## Hors connexion

Après une première visite, l'éditeur s'ouvre sans réseau. Seuls les éléments à télécharger, comme un modèle de transcription ou le convertisseur audio, demandent une connexion la première fois.
