import type { DeviceRoute } from './types';
import type { SupportClient, SupportTab } from './preferences';

interface SupportHost {
  name(frame: Window): string;
  device(frame: Window): DeviceRoute | null;
  invoke<T>(frame: Window, command: string, args: object): Promise<T>;
  dirty(frame: Window, value: boolean): void;
  settings(frame: Window, tab: SupportTab): void;
  ready(frame: Window, client: SupportClient): void;
}

// The host binds each frame to its project. Never take an ID from a form or URL.
export const host = (window.parent as Window & { hmiSupport: SupportHost }).hmiSupport;
export function invoke<T>(command: string, args: object = {}): Promise<T> {
  return host.invoke<T>(window, command, args);
}

let sync = () => {};
export function draftChanged(): void {
  sync();
}

export function watchDrafts(editorDirty: () => boolean): void {
  let previous = false;
  sync = () => {
    const dirty = editorDirty() || !!document.querySelector(
      '.project-dialog-overlay, .project-device-dialog[open], .project-save-state:is(.is-saving,.is-error), ' +
      '.checklist-note:not([hidden]), .ph-title-input:not([readonly])'
    );
    if (previous !== dirty) {
      previous = dirty;
      host.dirty(window, dirty);
    }
  };
  // The site editor is an overlay. The rest of the editors use native dialogs.
  const observer = new MutationObserver(sync);
  observer.observe(document.body, { childList: true });
  window.addEventListener("pagehide", () => {
    observer.disconnect();
    sync = () => {};
  }, { once: true });
  for (const type of ["input", "change", "close", "click", "keydown", "blur"]) {
    document.addEventListener(type, () => queueMicrotask(sync), true);
  }
}
