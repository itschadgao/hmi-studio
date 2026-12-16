/** 紧邻当前内容的少量辅助操作。 */
import { ChevronDown } from './lucide';
import { icon } from "./icons";

export function createActionMenu(label: string, items: ReadonlyArray<{ label: string; run: () => void }>): HTMLDetailsElement {
  const menu = document.createElement("details");
  menu.className = "action-menu";
  const toggle = document.createElement("summary");
  toggle.className = "action-menu-trigger";
  toggle.append(label, icon(ChevronDown, 14));
  const list = document.createElement("div");
  list.className = "action-menu-list";
  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.label;
    button.addEventListener("click", () => {
      menu.open = false;
      toggle.focus();
      item.run();
    });
    list.append(button);
  }
  menu.append(toggle, list);
  menu.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !menu.open) return;
    event.stopPropagation();
    menu.open = false;
    toggle.focus();
  });
  menu.addEventListener("focusout", event => {
    if (event.relatedTarget instanceof Node && menu.contains(event.relatedTarget)) return;
    menu.open = false;
  });
  return menu;
}
