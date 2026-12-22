import { create } from 'zustand';
import { useStore } from '../store/store';

/**
 * Which Preferences section is showing.
 *
 * Outside the dialog because sections can be linked to: the Companion entry of
 * the Edit menu opens Preferences on its own section. Kept across open and
 * close, as it always was: the section someone was last in is nearly always the
 * one they come back to.
 */
export type PreferencesTab = 'general' | 'preview' | 'captions' | 'companion' | 'data';

export const usePreferencesTab = create<{ tab: PreferencesTab }>()(() => ({ tab: 'general' }));

export function setPreferencesTab(tab: PreferencesTab): void {
  usePreferencesTab.setState({ tab });
}

export function openPreferences(tab: PreferencesTab): void {
  setPreferencesTab(tab);
  useStore.getState().setPreferencesOpen(true);
}

/**
 * `/app/#companion` opens the editor on its Companion section: the landing sends
 * people there to install it. Read once, then taken off the address, so that a
 * reload or a bookmark does not open it again. Nothing on a phone, which the
 * Companion does not exist for.
 */
export function followPreferencesLink(): void {
  if (location.hash !== '#companion') return;
  history.replaceState(history.state, '', location.pathname + location.search);
  if (!window.matchMedia('(pointer: coarse)').matches) openPreferences('companion');
}
