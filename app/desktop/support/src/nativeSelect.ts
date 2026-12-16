export function createNativeSelect(className = "select"): HTMLSelectElement {
  const select = document.createElement("select");
  select.className = className;
  if ("HTMLSelectedContentElement" in window) {
    const button = document.createElement("button");
    button.className = "hmi-native-value";
    button.type = "button";
    button.append(document.createElement("selectedcontent"));
    select.append(button);
    select.addEventListener("keydown", (event) => {
      if (event.target instanceof HTMLOptionElement) event.stopPropagation();
    });
  }
  return select;
}

export function replaceSelectOptions(select: HTMLSelectElement, ...options: HTMLOptionElement[]): void {
  // Only clear options, leaving the native picker trigger and its selected content in place.
  select.options.length = 0;
  select.append(...options);
}
