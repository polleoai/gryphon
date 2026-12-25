/**
 * Obsidian API shims that keep one behaviour across every Obsidian version
 * Gryphon supports (manifest minAppVersion → today) without calling APIs
 * Obsidian has deprecated.
 */

import { Notice, requireApiVersion } from "obsidian";
import type { App, ButtonComponent } from "obsidian";

/**
 * Style a button the way ButtonComponent.setWarning() does, without the
 * deprecated call. Since 1.13 Obsidian defines setWarning() as
 * setDestructive().setCta(); before that it added the mod-warning class.
 */
export function warningButton(btn: ButtonComponent): ButtonComponent {
  if (requireApiVersion("1.13.0")) return btn.setDestructive().setCta();
  btn.buttonEl.addClass("mod-warning");
  return btn;
}

/**
 * A Notice plus the element its message is rendered into — the element the
 * deprecated `noticeEl` property returned (since 1.8.7 it is the same element
 * as `messageEl`). The message is passed as a fragment holding one text node;
 * after construction that node's parent is that element, on every version.
 * `el` is null only if the host's Notice didn't render the message (tests).
 */
export function noticeWithElement(message: string, duration?: number): { notice: Notice; el: HTMLElement | null } {
  const text = activeDocument.createTextNode(message);
  const fragment = activeWindow.createFragment();
  fragment.appendChild(text);
  const notice = new Notice(fragment, duration);
  return { notice, el: text.parentElement };
}

/**
 * Obsidian's storage for one vault on this computer, outside the vault's folder. It came with 1.8.7: before that,
 * load() finds nothing and save() does nothing.
 */
export function vaultStorage(app: App): { load(key: string): unknown; save(key: string, value: string | null): void } {
  return {
    load: (key) => (requireApiVersion("1.8.7") && typeof app.loadLocalStorage === "function" ? (app.loadLocalStorage(key) as unknown) : null),
    save: (key, value) => { if (requireApiVersion("1.8.7") && typeof app.saveLocalStorage === "function") app.saveLocalStorage(key, value); },
  };
}
