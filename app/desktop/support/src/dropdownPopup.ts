const EDGE = 8;
const GAP = 4;
const MIN_WIDTH = 144;

export function mountDropdownPopup(
  popup: HTMLElement,
  anchor: HTMLElement,
  parent = anchor.closest("dialog[open]") ?? document.body,
): void {
  parent.append(popup);
  popup.hidden = false;
  if (typeof popup.showPopover === "function") {
    popup.setAttribute("popover", "manual");
    popup.showPopover();
  }
}

export function placeDropdownPopup(popup: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  // DOMRects include the support page's CSS zoom. Fixed positioning uses local CSS units.
  popup.style.width = "100px";
  const scale = popup.getBoundingClientRect().width / 100 || 1;
  const edge = EDGE * scale;
  const gap = GAP * scale;
  const width = Math.max(0, Math.min(window.innerWidth - edge * 2, Math.max(MIN_WIDTH * scale, rect.width)));
  const left = Math.max(edge, Math.min(rect.left, window.innerWidth - edge - width));
  popup.style.width = `${width / scale}px`;
  popup.style.left = `${left / scale}px`;

  popup.style.removeProperty("--dropdown-available-height");
  const height = popup.getBoundingClientRect().height;
  const below = Math.max(0, window.innerHeight - rect.bottom - gap - edge);
  const above = Math.max(0, rect.top - gap - edge);
  const opensAbove = height > below && above > below;
  const available = opensAbove ? above : below;
  const top = opensAbove ? rect.top - gap - Math.min(height, available) : rect.bottom + gap;
  popup.style.setProperty("--dropdown-available-height", `${available / scale}px`);
  popup.style.top = `${top / scale}px`;
}
