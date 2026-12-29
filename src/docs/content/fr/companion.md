---
title: Le Companion local
description: Une application facultative qui laisse des agents IA travailler dans SelfCut, ajoute des formats professionnels et ouvre les fichiers que le navigateur ne lit pas.
---

SelfCut est complet dans votre navigateur. Rien de ce qui suit n'est nécessaire pour monter, sous-titrer, étalonner et exporter une vidéo.

Le Companion local est une petite application gratuite pour Windows, macOS et Linux. Sur un ordinateur, il ajoute trois choses :

- des [agents IA](../agents/) qui travaillent sur votre projet avec vous,
- des [exports en ProRes et en DNxHR](../native-formats/), ou par votre puce graphique,
- l'[ouverture de fichiers](../native-formats/) que le navigateur ne lit pas.

## L'installer

Le plus simple est de passer par [l'éditeur](/app/), sur votre ordinateur : choisissez `ui:menu.edit/menu.edit.companion`, et il vous propose l'installation qui convient à votre système. Vous pouvez aussi l'installer d'ici.

**Sous Windows**

1. [Téléchargez le Companion](https://github.com/Alegzandr/selfcut/releases/latest/download/selfcut-companion-windows-x64.exe).
2. Ouvrez le fichier. Windows peut annoncer qu'il a protégé votre ordinateur, car il ne connaît pas encore cette application. Si vous avez pris le fichier avec le lien ci-dessus, cliquez sur **Informations complémentaires**, puis sur **Exécuter quand même**.
3. L'application se met en place et son icône apparaît près de l'horloge.
4. Supprimez le fichier téléchargé si vous le souhaitez. Il ne sert plus.

**Sous macOS et Linux**

Ouvrez l'application Terminal, collez cette ligne et appuyez sur Entrée :

```
curl -fsSL https://selfcut.alegzandr.com/install.sh | sh
```

L'installation ne concerne que votre compte et ne demande pas de mot de passe administrateur.

## Connecter l'éditeur

1. Ouvrez SelfCut dans Chrome ou Edge.
2. Choisissez `ui:menu.edit/menu.edit.companion`, puis appuyez sur `ui:companion.connect`.
3. Le navigateur propose d'ouvrir SelfCut Companion. Acceptez.
4. Il peut aussi demander si SelfCut peut accéder à votre réseau local, ou aux applications de cet appareil. Acceptez également, sinon les deux ne peuvent pas se parler.

C'est à faire une fois par navigateur.

## L'ouverture et la fermeture

Une fois connecté, le Companion s'ouvre avec SelfCut et se ferme tout seul environ 30 secondes après que vous avez quitté le dernier onglet de SelfCut. Si un export ou un agent travaille encore, il attend la fin.

Votre navigateur demande une confirmation quand SelfCut l'ouvre. Cochez la case qui l'autorise toujours, et la question ne revient plus. Si le Companion ne s'ouvre pas trois fois de suite, SelfCut n'essaie plus, jusqu'à ce que vous vous reconnectiez ou qu'un export en ProRes en ait besoin.

Pour ne plus vous en servir, appuyez sur `ui:companion.disconnect` : SelfCut ne l'ouvre plus. Avec `ui:companion.forget`, ce navigateur perd aussi son accès, jusqu'à ce que vous le connectiez de nouveau.

## Ce que montre le panneau

Tout ce qui concerne le Companion se règle dans `ui:menu.edit/menu.edit.companion`. Une fois connecté, il affiche :

| Ligne | Ce qu'elle veut dire |
| --- | --- |
| `ui:companion.version` | La version du Companion sur cet ordinateur |
| `ui:companion.formats` | Les [formats supplémentaires](../native-formats/) que cet ordinateur sait écrire |
| `ui:companion.renders` | Le dossier où arrivent ses exports |
| `ui:companion.agents` | Ce que les [agents](../agents/) peuvent faire, et lesquels sont connectés |
| `ui:companion.mcp.title` | Les textes à copier dans votre agent |

En haut à droite de l'éditeur, une petite icône vous indique que le Companion est connecté. Quand un agent travaille, son nom s'y affiche. L'icône devient orange si la connexion est perdue, et un clic dessus ouvre le panneau. Sans Companion, il n'y a pas d'icône.

## L'icône près de l'horloge

Le Companion n'a pas de fenêtre. C'est une icône près de l'horloge sous Windows et Linux, et dans la barre des menus sur un Mac. Cliquez dessus pour ouvrir son menu, qui est en anglais :

| Ligne | Ce qu'elle fait |
| --- | --- |
| **Ready, nothing connected** | Le Companion tourne, et ni un éditeur ni un agent ne s'en sert |
| **Connected to the editor** | SelfCut est ouvert et connecté. Quand un agent travaille, son nom apparaît ici |
| **Open SelfCut** | Ouvre l'éditeur dans votre navigateur |
| **Open renders folder** | Ouvre le dossier où arrivent ses exports |
| **Forget paired browsers** | Retire l'accès de tous les navigateurs. Chacun devra se reconnecter |
| **Version, up to date** | Cliquez pour chercher une nouvelle version |
| **Restart to update** | Une nouvelle version est prête. Cliquez pour y passer tout de suite, ou laissez faire : cela se fera tout seul plus tard |
| **Quit** | Ferme le Companion. Il se rouvre la prochaine fois que vous ouvrez SelfCut, ou quand un agent en a besoin |

Si vous ne voyez pas l'icône sous Windows, cliquez sur la flèche près de l'horloge : Windows en range certaines à cet endroit. Sous Linux, certains bureaux comme GNOME ne l'affichent qu'avec une extension. Le Companion fonctionne sans elle.

Il ne démarre pas avec votre ordinateur. Si vous ou un agent l'avez ouvert et que SelfCut ne s'y est jamais connecté, il reste ouvert jusqu'à ce que vous le quittiez.

## Les mises à jour

Elles se font toutes seules, sans fenêtre ni question. Le Companion attend que personne ne s'en serve pour redémarrer. Si une nouvelle version ne démarre pas, la précédente revient d'elle-même.

Vous pouvez aussi l'installer de nouveau par-dessus l'ancienne. Si un export est en cours, l'installation l'attend une minute au plus, puis laisse l'ancienne version en place : recommencez une fois l'export fini.

## S'il s'arrête

Votre montage continue, car votre projet vit dans le navigateur. Seul un export que le Companion était en train d'écrire est à relancer. SelfCut se reconnecte quand il revient.

## Les messages que vous pouvez voir

Pendant la connexion :

- `ui:companion.phase.connecting`\
  SelfCut regarde si le Companion est déjà ouvert. Cela prend un instant.
- `ui:companion.phase.launching`\
  Le navigateur vous demande s'il peut l'ouvrir. Acceptez. Si vous ne voyez pas la question, elle est peut-être derrière une autre fenêtre. `ui:companion.cancel` arrête la tentative.

Quand quelque chose bloque :

- `ui:companion.failure.notFound`\
  Installez-le, ou ouvrez-le vous-même comme une autre application, puis appuyez sur `ui:companion.retry`.
- `ui:companion.failure.notPaired`\
  La question du navigateur a été fermée ou refusée. Appuyez sur `ui:companion.retry` et acceptez-la.
- `ui:companion.phase.blocked`\
  L'accès a été refusé auparavant, par vous ou par votre navigateur. Cliquez sur l'icône à gauche de l'adresse, ouvrez les paramètres du site, autorisez l'accès au réseau local ou aux applications de cet appareil, puis appuyez sur `ui:companion.retry`.
- `ui:companion.phase.incompatible`\
  L'un des deux est plus ancien que l'autre. Quittez le Companion depuis son icône, rechargez SelfCut, puis reconnectez-vous. Si le message reste, installez de nouveau le Companion.
- `ui:companion.failure.browser`\
  Prenez Chrome ou Edge.
- `ui:companion.failure.error`\
  Quittez le Companion depuis son icône, rouvrez-le et connectez-vous. Si vous avez appuyé de nombreuses fois de suite sur le bouton, attendez d'abord une minute.

Plus tard :

- `ui:companion.phase.lost`\
  Le Companion a été fermé, ou redémarre pour une mise à jour. Votre projet est intact et vous pouvez continuer à monter. SelfCut se reconnecte tout seul pendant une dizaine de minutes. Passé ce délai, appuyez sur `ui:companion.connect`.
- `ui:companion.phase.absent`\
  Tout va bien : ce navigateur ne se sert pas du Companion en ce moment.

## Ce qui reste privé

Vos vidéos restent sur votre ordinateur. Le Companion ne va en ligne que pour chercher ses mises à jour, et seuls les navigateurs que vous avez connectés peuvent s'en servir.

L'exception, c'est ce que demande un agent IA, si vous en utilisez un. Voyez [ce que reçoit votre agent](../agents/).

## Avec quels navigateurs

Chrome et Edge. Safari n'autorise pas un site à joindre une application de votre ordinateur : l'éditeur y fonctionne en entier, sans le Companion. Il n'existe pas de Companion pour téléphone ou tablette.

## Le supprimer

- **Windows** : dans Paramètres, Applications, supprimez SelfCut Companion.
- **macOS** : quittez-le depuis son icône, puis mettez SelfCut Companion à la corbeille. Il est dans le dossier Applications de votre dossier d'utilisateur.
- **Linux** : collez cette ligne dans un terminal.

```
~/.local/bin/selfcut-companion uninstall
```

Vos exports et vos projets restent. Les copies gardées avant qu'un agent ne modifie un fichier de projet aussi : voyez [récupérer un projet](../troubleshooting/).
