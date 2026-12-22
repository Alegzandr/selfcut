---
title: Travailler avec un agent IA
nav: Agents IA
description: Connecter Claude Code, Claude Desktop ou un autre agent, demander des retouches avec vos mots et décider de ce qu'il peut voir et changer.
---

Si vous utilisez déjà un agent IA, il peut travailler dans SelfCut : trouver des rushes, couper, poser des titres, régler le son et la couleur, regarder le résultat et l'exporter. Ce qu'il fabrique est un projet ordinaire, que vous pouvez ouvrir et modifier.

SelfCut ne fournit pas d'agent : vous apportez le vôtre. Tout agent compatible MCP convient, dont Claude Code et Claude Desktop.

## Configurer votre agent

Commencez par [installer le Companion et connecter l'éditeur](../companion/). Choisissez ensuite `ui:menu.edit/menu.edit.companion` et ouvrez `ui:companion.mcp.title`. Vous y trouvez deux textes à copier, prêts pour votre ordinateur.

**Avec Claude Code**

1. Copiez le premier texte.
2. Collez-le dans un terminal et appuyez sur Entrée.
3. Relancez Claude Code.

**Avec Claude Desktop**

1. Copiez le second texte.
2. Dans Claude Desktop, ouvrez les paramètres, puis la partie Développeur, et modifiez la configuration.
3. Collez le texte dans le fichier qui s'ouvre, enregistrez-le et redémarrez Claude Desktop. Si le fichier contient déjà d'autres outils, ajoutez la partie `selfcut` à côté.

**Avec un autre agent**, collez le second texte dans ses réglages, là où il liste ses outils.

C'est à faire une seule fois. Dès lors, votre agent ouvre le Companion quand il en a besoin.

**Pour vérifier que tout marche**, demandez à votre agent : « Qu'est-ce qui est ouvert dans SelfCut ? » Il doit vous donner le nom de votre projet. Dans le panneau, `ui:companion.agents.none` laisse place au nom de votre agent.

## Ce que vous pouvez demander

Dites ce que vous voulez comme à une personne.

| Vous voulez | Par exemple |
| --- | --- |
| Commencer un projet | « Crée un projet en 9:16 nommé Récap avec les vidéos de mon dossier Voyage. » |
| Trier des rushes | « Regarde ces plans et dis-moi lesquels sont nets. » |
| Couper | « Supprime les trous entre les clips et les silences de l'interview. » |
| Ajouter du texte | « Ouvre sur le titre Highlights #12, et ajoute les sous-titres de interview.srt. » |
| Régler | « Baisse la musique sous la voix, et réchauffe le deuxième plan. » |
| Vérifier | « Regarde une image toutes les cinq secondes et corrige ce qui est mal cadré. » |
| Exporter | « Exporte pour TikTok en 1080p, puis un master en ProRes. » |

Il sait aussi flouter une zone, animer un mouvement, régler les transitions et la vitesse, poser des marqueurs et changer le format du projet.

## Sous vos yeux, ou de son côté

**Dans le projet que vous avez ouvert.** Précisez-le : « dans le projet que j'ai ouvert ». Les modifications arrivent sur votre timeline pendant que vous regardez, et vous pouvez continuer à travailler. Si SelfCut est ouvert dans plusieurs onglets, l'agent prend celui que vous avez utilisé en dernier. Si vous ouvrez un autre projet dans cet onglet, il s'arrête plutôt que de modifier le mauvais.

**Dans un fichier de projet.** Un agent peut créer un projet ou ouvrir l'un de vos fichiers `.selfcut`, même quand SelfCut est fermé. Il faut pour cela Chrome, Edge ou Brave sur votre ordinateur. Le fichier est enregistré après chaque changement. Ouvrez-le avec `ui:menu.file/menu.file.open` pour voir le résultat.

Pour laisser un agent essayer des choses sans toucher à votre montage, demandez-lui de travailler sur une copie.

## Décider de ce qu'il peut faire

Dans `ui:menu.edit/menu.edit.companion`, choisissez ce que les agents obtiennent pour les projets ouverts dans ce navigateur :

| Réglage | L'agent peut |
| --- | --- |
| `ui:companion.access.edit` | Voir le projet, l'exporter et le modifier |
| `ui:companion.access.view` | Voir le projet et l'exporter, sans le modifier |
| `ui:companion.access.off` | Ne rien en voir |

Le choix s'applique aussitôt, même à un agent au travail. Il ne concerne pas les fichiers de projet sur votre disque, qu'un agent peut ouvrir de lui-même.

## Annuler

Chaque changement fait par un agent est une étape que vous pouvez annuler. Un message vous dit quel agent a fait quoi, avec un bouton `ui:companion.undo`. Quand plusieurs changements se suivent de près, le message les compte et le bouton les annule tous. Si l'agent est lui-même revenu en arrière, il n'y a pas de bouton : utilisez `key:ctrl+Z` ou `key:ctrl+shift+Z`. `key:ctrl+Z` fonctionne comme toujours.

## Vos fichiers

- Un agent peut utiliser les fichiers de votre dossier d'utilisateur, mais pas les dossiers cachés ni ceux du système.
- Il n'ouvre que les vidéos, les sons, les images, les sous-titres, les fichiers de couleur `.cube` et les projets SelfCut.
- Vos vidéos ne sont jamais modifiées.
- Il ne doit remplacer un fichier que si vous le demandez. Sinon, il en crée un nouveau.
- Avant qu'un agent change pour la première fois l'un de vos fichiers de projet, le Companion en garde une copie. Voyez [retrouver un projet](../troubleshooting/).
- Si vous enregistrez un fichier de projet pendant qu'un agent y travaille, le vôtre reste tel quel. La version de l'agent est posée à côté.

Les projets qu'il crée vont dans le dossier `SelfCut/Projects`, dans votre dossier de vidéos.

## Ce que reçoit votre agent

Vos fichiers vidéo restent sur votre ordinateur. Ce que l'agent consulte lui est envoyé, et le plus souvent à l'entreprise qui le fournit, selon les conditions de celle-ci :

- le nom des fichiers et des dossiers qu'il parcourt,
- le contenu du projet, textes compris,
- les images qu'il demande, tirées de vos vidéos ou du montage.

SelfCut ne les envoie à personne d'autre. Pour un projet qui ne doit pas quitter votre ordinateur, choisissez `ui:companion.access.off` et ne demandez pas à un agent d'ouvrir son fichier.

## Limites

- Un agent peut se tromper. Regardez le résultat avant de le publier.
- Un agent n'entend pas votre vidéo. Il juge le son à ses niveaux et à ses silences.
- Il ne peut pas lancer les sous-titres automatiques. Donnez-lui un texte ou un fichier de sous-titres, ou commencez par [transcrire dans l'éditeur](../subtitles/).
- Si les vidéos d'un fichier de projet ont été déplacées, il les cherche près du projet et parmi celles qu'il connaît déjà. S'il ne les trouve pas, dites-lui où elles sont.
- Il ne modifie pas un projet enregistré par une version plus récente de SelfCut que la sienne, pour n'en rien perdre. Le Companion se met à jour tout seul : quittez-le depuis son icône, ouvrez-le de nouveau et réessayez un peu plus tard.
