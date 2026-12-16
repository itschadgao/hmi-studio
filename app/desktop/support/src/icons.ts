// 图标工具函数（基于 lucide 按需导入，纯 DOM 操作）

import {
  createElement,
  Activity,
  FileText,
  Layers,
  Search,
  X,
  Minus,
  Square,
  Copy,
  TriangleAlert,
  ThumbsUp,
  ThumbsDown,
  ChevronRight,
  ChevronDown,
  Check,
  FolderOpen,
  Info,
  type IconNode,
} from './lucide';

/**
 * 创建 SVG 图标 DOM 节点
 * @param node Lucide 图标节点定义
 * @param size 图标宽高像素，默认 16
 */
export function icon(node: IconNode, size: number = 16): SVGElement {
  const el = createElement(node, {
    width: size,
    height: size,
    "stroke-width": 2,
  });
  el.setAttribute("aria-hidden", "true");
  return el;
}

export {
  Activity,
  FileText,
  Layers,
  Search,
  X,
  Minus,
  Square,
  Copy,
  TriangleAlert,
  ThumbsUp,
  ThumbsDown,
  ChevronRight,
  ChevronDown,
  Check,
  FolderOpen,
  Info,
  type IconNode,
};
