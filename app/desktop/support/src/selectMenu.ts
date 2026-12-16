import { Check, ChevronDown } from './lucide';
import { icon } from "./icons";
import { mountDropdownPopup, placeDropdownPopup } from "./dropdownPopup";

export interface SelectOption {
  value: string;
  label: string;
  /** 右侧灰色小字（可选） */
  hint?: string;
  disabled?: boolean;
}

export interface SelectMenuOptions {
  options: SelectOption[];
  value: string;
  /** value 在候选里找不到时显示的灰字 */
  placeholder?: string;
  width?: number | "full";
  onChange: (value: string) => void;
  ariaLabel: string;
}

export interface SelectMenuHandle {
  element: HTMLElement;
  setValue(v: string): void;
  setOptions(o: SelectOption[]): void;
  setDisabled(d: boolean): void;
}

/** 选项多于这个数时，弹出列表顶部加一个过滤输入框 */
const FILTER_THRESHOLD = 10;
/** 打开中的菜单（同一时间只留一个） */
let openCloser: (() => void) | null = null;
let seq = 0;

/**
 * 建一个自绘下拉
 * @param opts 候选、当前值、宽度、选中回调
 */
export function createSelectMenu(opts: SelectMenuOptions): SelectMenuHandle {
  const uid = ++seq;
  let options: SelectOption[] = opts.options.slice();
  let value = opts.value;
  let disabled = false;
  let opened = false;
  let filterText = "";
  /** 过滤后的候选（键盘上下键在它里面走） */
  let shown: SelectOption[] = [];
  /** 键盘高亮的下标（-1 表示没有） */
  let activeIndex = -1;

  // ---- 触发框 ----
  const root = document.createElement("div");
  root.className = "tsm";
  if (opts.width === "full") root.classList.add("tsm--full");
  else if (typeof opts.width === "number") root.style.width = `${opts.width}px`;

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "tsm-trigger";
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-label", opts.ariaLabel);

  const valueEl = document.createElement("span");
  valueEl.id = `tsm-value-${uid}`;
  valueEl.className = "tsm-value";
  trigger.setAttribute("aria-describedby", valueEl.id);
  const arrowEl = document.createElement("span");
  arrowEl.className = "tsm-arrow";
  arrowEl.appendChild(icon(ChevronDown, 14));
  trigger.append(valueEl, arrowEl);
  root.appendChild(trigger);

  // ---- 弹出列表 ----
  const popup = document.createElement("div");
  popup.className = "tsm-popup";
  popup.hidden = true;

  const filterWrap = document.createElement("div");
  filterWrap.className = "tsm-filter-wrap";
  filterWrap.hidden = true;
  const filterInput = document.createElement("input");
  filterInput.type = "text";
  filterInput.className = "tsm-filter";
  filterInput.placeholder = "输入关键字筛选";
  filterInput.setAttribute("role", "combobox");
  filterInput.setAttribute("aria-label", `${opts.ariaLabel}：输入关键字筛选`);
  filterInput.setAttribute("aria-autocomplete", "list");
  filterInput.setAttribute("aria-expanded", "true");
  filterWrap.appendChild(filterInput);

  const list = document.createElement("div");
  list.id = `tsm-list-${uid}`;
  list.className = "tsm-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", opts.ariaLabel);

  popup.append(filterWrap, list);

  // ---- 取值与显示 ----
  function currentOption(): SelectOption | undefined {
    return options.find((o) => o.value === value);
  }

  function syncValue(): void {
    const hit = currentOption();
    const fallback = opts.placeholder ?? "";
    valueEl.textContent = hit ? hit.label : fallback;
    valueEl.classList.toggle("is-placeholder", hit === undefined);
    trigger.title = hit ? hit.label : fallback;
  }

  function renderItems(): void {
    list.replaceChildren();
    const query = filterText.trim().toLowerCase();
    shown = query
      ? options.filter(
          (o) =>
            o.label.toLowerCase().includes(query) || o.value.toLowerCase().includes(query)
        )
      : options.slice();

    if (shown.length === 0) {
      const empty = document.createElement("div");
      empty.className = "tsm-empty";
      empty.textContent = "没有匹配的选项";
      list.appendChild(empty);
      return;
    }

    shown.forEach((opt, index) => {
      const item = document.createElement("div");
      item.className = "tsm-item";
      item.id = `tsm-${uid}-${index}`;
      item.setAttribute("role", "option");
      const selected = opt.value === value;
      item.setAttribute("aria-selected", selected ? "true" : "false");
      item.classList.toggle("is-selected", selected);
      item.classList.toggle("is-active", index === activeIndex);
      item.classList.toggle("is-disabled", opt.disabled === true);
      if (opt.disabled === true) item.setAttribute("aria-disabled", "true");

      const check = document.createElement("span");
      check.className = "tsm-check";
      if (selected) check.appendChild(icon(Check, 14));

      const label = document.createElement("span");
      label.className = "tsm-label";
      label.textContent = opt.label;

      item.append(label);
      if (opt.hint !== undefined && opt.hint !== "") {
        const hint = document.createElement("span");
        hint.className = "tsm-hint";
        hint.textContent = opt.hint;
        item.appendChild(hint);
      }
      item.append(check);

      // 不抢焦点：焦点留在触发框上，键盘才好统一处理
      item.addEventListener("mousedown", (e) => e.preventDefault());
      item.addEventListener("click", () => choose(opt));
      item.addEventListener("mouseenter", () => {
        if (!opt.disabled) setActive(index, false);
      });
      list.appendChild(item);
    });
  }

  function setActive(index: number, scroll = true): void {
    activeIndex = index;
    const nodes = list.querySelectorAll<HTMLElement>(".tsm-item");
    nodes.forEach((node, i) => node.classList.toggle("is-active", i === activeIndex));
    const active = nodes[activeIndex];
    if (active) {
      trigger.setAttribute("aria-activedescendant", active.id);
      filterInput.setAttribute("aria-activedescendant", active.id);
      if (scroll) {
        const top = active.offsetTop;
        const bottom = top + active.offsetHeight;
        if (top < list.scrollTop) list.scrollTop = top;
        else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
      }
    } else {
      trigger.removeAttribute("aria-activedescendant");
      filterInput.removeAttribute("aria-activedescendant");
    }
  }

  // ---- 开 / 关 ----
  function onOutsideInteraction(e: Event): void {
    const target = e.target as Node | null;
    if (target && (popup.contains(target) || root.contains(target))) return;
    close(false);
  }

  function onViewportChange(e: Event): void {
    if (e.type === "scroll" && e.target instanceof Node && popup.contains(e.target)) return;
    close(false);
  }

  function close(restoreFocus: boolean): void {
    if (!opened) return;
    opened = false;
    popup.hidden = true;
    popup.remove();
    root.classList.remove("is-open");
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-controls");
    trigger.removeAttribute("aria-activedescendant");
    filterInput.removeAttribute("aria-activedescendant");
    document.removeEventListener("pointerdown", onOutsideInteraction, true);
    document.removeEventListener("focusin", onOutsideInteraction, true);
    window.removeEventListener("resize", onViewportChange);
    window.removeEventListener("scroll", onViewportChange, true);
    window.removeEventListener("blur", onViewportChange);
    window.removeEventListener("pagehide", onViewportChange);
    if (openCloser === closeSelf) openCloser = null;
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function closeSelf(): void {
    close(false);
  }

  function open(): void {
    if (opened || disabled) return;
    openCloser?.();
    opened = true;
    activeIndex = -1;
    filterText = "";
    filterInput.value = "";
    filterWrap.hidden = options.length <= FILTER_THRESHOLD;
    renderItems();
    mountDropdownPopup(popup, trigger);
    root.classList.add("is-open");
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-controls", list.id);
    filterInput.setAttribute("aria-controls", list.id);
    placeDropdownPopup(popup, trigger);
    list.scrollTop = 0;
    setActive(preferredIndex());
    openCloser = closeSelf;
    document.addEventListener("pointerdown", onOutsideInteraction, true);
    document.addEventListener("focusin", onOutsideInteraction, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("blur", onViewportChange);
    window.addEventListener("pagehide", onViewportChange);
    if (!filterWrap.hidden) filterInput.focus({ preventScroll: true });
  }

  function firstEnabledIndex(): number {
    return shown.findIndex((o) => o.disabled !== true);
  }

  function preferredIndex(): number {
    const index = shown.findIndex((o) => o.value === value && !o.disabled);
    return index >= 0 ? index : firstEnabledIndex();
  }

  function choose(opt: SelectOption): void {
    if (opt.disabled === true) return;
    const changed = opt.value !== value;
    value = opt.value;
    syncValue();
    close(true);
    if (changed) opts.onChange(value);
  }

  function move(delta: number): void {
    let next = activeIndex < 0 && delta < 0 ? 0 : activeIndex;
    for (let i = 0; i < shown.length; i += 1) {
      next = ((next + delta) % shown.length + shown.length) % shown.length;
      if (!shown[next].disabled) {
        setActive(next);
        return;
      }
    }
  }

  function chooseActive(): void {
    const opt = shown[activeIndex];
    if (opt) choose(opt);
  }

  // ---- 键盘：触发框 ----
  trigger.addEventListener("click", () => {
    if (opened) close(true);
    else open();
  });

  trigger.addEventListener("keydown", (e) => {
    if (disabled) return;
    if (opened && ["Enter", " ", "ArrowDown", "ArrowUp", "Escape", "Tab"].includes(e.key)) e.stopPropagation();
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
      e.preventDefault();
      if (!opened) open();
      else if (e.key === "ArrowDown") move(1);
      else chooseActive();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!opened) open();
      else move(-1);
      return;
    }
    if (e.key === "Escape" || e.key === "Tab") {
      if (opened) {
        if (e.key === "Escape") e.preventDefault();
        e.stopPropagation();
        close(e.key === "Escape");
      }
    }
  });

  // ---- 键盘：过滤输入框 ----
  function onFilterKeyDown(e: KeyboardEvent): void {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      chooseActive();
    } else if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "Tab") {
      // Continue tabbing from the trigger, since the search field is mounted in a portal.
      close(true);
    }
    e.stopPropagation();
  }

  filterInput.addEventListener("keydown", onFilterKeyDown);
  filterInput.addEventListener("input", () => {
    filterText = filterInput.value;
    renderItems();
    list.scrollTop = 0;
    placeDropdownPopup(popup, trigger);
    setActive(firstEnabledIndex(), false);
  });

  syncValue();

  return {
    element: root,
    setValue(v: string): void {
      value = v;
      syncValue();
      if (opened) {
        renderItems();
        setActive(preferredIndex());
      }
    },
    setOptions(next: SelectOption[]): void {
      options = next.slice();
      if (opened) {
        renderItems();
        placeDropdownPopup(popup, trigger);
        setActive(preferredIndex());
      }
      syncValue();
    },
    setDisabled(d: boolean): void {
      disabled = d;
      trigger.disabled = d;
      root.classList.toggle("is-disabled", d);
      if (d) close(false);
    },
  };
}
