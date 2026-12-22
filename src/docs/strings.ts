import type { DocLang } from './langs';
import type { DocGroupId } from './pages';

/**
 * The words around the documentation: navigation, headings of the index. The
 * pages themselves are Markdown, in `content/`. Not in the landing's
 * dictionaries, which exist in every language of the site; these exist only in
 * the languages of `DOC_LANGS`.
 */
interface DocStrings {
  title: string;
  metaTitle: string;
  description: string;
  navLabel: string;
  tocLabel: string;
  breadcrumbLabel: string;
  pagerLabel: string;
  previous: string;
  next: string;
  groups: Record<DocGroupId, string>;
}

export const DOC_STRINGS: Record<DocLang, DocStrings> = {
  en: {
    title: 'Documentation',
    metaTitle: 'Documentation · SelfCut',
    description:
      'How to edit a video with SelfCut, from the first import to the finished file: step by step tutorials, timeline, sound, subtitles, colour and export.',
    navLabel: 'Documentation pages',
    tocLabel: 'On this page',
    breadcrumbLabel: 'You are here',
    pagerLabel: 'Previous and next page',
    previous: 'Previous',
    next: 'Next',
    groups: {
      start: 'Getting started',
      learn: 'Learn step by step',
      edit: 'Editing',
      picture: 'Picture',
      deliver: 'Delivering',
      companion: 'Companion and agents',
      reference: 'Reference',
    },
  },
  fr: {
    title: 'Documentation',
    metaTitle: 'Documentation · SelfCut',
    description:
      'Monter une vidéo avec SelfCut, du premier import au fichier fini : tutoriels pas à pas, timeline, son, sous-titres, couleur et export.',
    navLabel: 'Pages de la documentation',
    tocLabel: 'Sur cette page',
    breadcrumbLabel: 'Vous êtes ici',
    pagerLabel: 'Page précédente et page suivante',
    previous: 'Précédent',
    next: 'Suivant',
    groups: {
      start: 'Prise en main',
      learn: 'Apprendre pas à pas',
      edit: 'Monter',
      picture: 'Image',
      deliver: 'Livrer',
      companion: 'Companion et agents',
      reference: 'Référence',
    },
  },
};
