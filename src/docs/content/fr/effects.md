---
title: Effets et presets
nav: Effets et presets
description: Appliquer un effet prêt à l'emploi à un clip ou à toute une piste, et enregistrer vos réglages pour les réutiliser.
---

## Appliquer un effet

![L'onglet Effets de la bibliothèque : vos presets, vos looks, puis les effets vidéo et audio.](/docs-images/fr/effects.webp)

Ouvrez l'onglet `ui:library.tab.effects` de la bibliothèque.

- **Sur le clip sélectionné** : double-cliquez sur l'effet.
- **Sur n'importe quel clip** : glissez l'effet dessus.
- **Sur toute une piste** : glissez-le sur l'en-tête de la piste.

Un effet n'est rien d'autre que des réglages remplis pour vous. Vous les retrouvez ensuite dans l'inspecteur et pouvez tous les modifier.

| Effet vidéo | Ce qu'il règle |
| --- | --- |
| `ui:inspector.filters.bw` `ui:inspector.filters.warm` `ui:inspector.filters.cool` `ui:inspector.filters.vintage` `ui:inspector.filters.vivid` | Les [réglages de couleur](../colour/) |
| `ui:inspector.adjust.vignette` `ui:inspector.adjust.blur` `ui:inspector.adjust.sharpen` | Le curseur du même nom |
| `ui:inspector.adjust.motionBlur` | Le curseur du même nom, sur les [clips vidéo seulement](../colour/#rendre-un-mouvement-plus-fluide) |
| `ui:menu.clip.punchIn` | Un [zoom sur la coupe](../picture/#zoomer-sur-une-coupe) |
| `ui:inspector.zoomAnim` | Un lent mouvement avant ou arrière |

Les effets audio sont expliqués dans [Régler le son](../audio/#les-effets).

**Rien ne se passe ?** `msg:library.effects.noSelection` Un effet audio demande un clip avec du son, un effet vidéo un clip avec une image : sinon, le message est `msg:library.effects.rejected`

### Retirer un effet

- **Vidéo** : appuyez sur `ui:inspector.reset` à côté de `ui:inspector.adjust`, ou remettez le curseur en place d'un double-clic.
- **Audio** : appuyez sur la croix à côté de l'effet, sous `ui:inspector.audioFx`.

## Des effets sur toute une piste

La baguette dans l'en-tête d'une piste, `ui:track.fx.open`, montre les réglages appliqués à tout ce qu'elle contient, maintenant et plus tard. Ils s'ajoutent aux effets de chaque clip.

- Sur une piste vidéo : un look et les réglages de couleur, pour donner le même style à toute la vidéo.
- Sur une piste audio : les cinq effets audio, pour toutes les prises d'une même voix par exemple.

Ces réglages restent les mêmes du début à la fin : ils ne s'animent pas. Un zoom ne s'applique pas à une piste, seulement à un clip.

## Enregistrer vos propres réglages

Un preset garde les réglages d'un clip qui ont un sens ailleurs : les curseurs de couleur, la position, l'échelle et la rotation, leurs images clés, le zoom lent et les effets audio. Les looks importés, les courbes, le fond vert, le recadrage, les zones et la vitesse n'en font pas partie.

1. Sélectionnez le clip et prenez `ui:menu.file/menu.file.savePreset`. Vous obtenez un fichier `.sfx`.
2. Dans n'importe quel projet, `ui:menu.file/menu.file.importPreset` le ramène. Si des clips sont sélectionnés, il s'applique à eux aussitôt.
3. Il attend ensuite sous `ui:library.effects.presets`, dans l'onglet `ui:library.tab.effects`, prêt pour d'autres clips.

> Les presets restent dans la liste jusqu'à la fermeture de l'onglet. Gardez le fichier : il faudra l'importer de nouveau la prochaine fois.

**Le plan a bougé quand vous avez appliqué un preset ?** Il emporte aussi le cadrage du clip dont il vient. `ui:inspector.reset`, à côté de `ui:inspector.transform`, remet l'image en place sans toucher aux couleurs.

**`msg:errors.preset.empty`** Le clip n'a que ses réglages d'origine : il n'y a encore rien à enregistrer.

**`msg:preset.truncated`** Le preset contient une animation plus longue que le clip qui le reçoit. La fin du mouvement manque : vérifiez-la.
