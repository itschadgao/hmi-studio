// 资源包故障代码词表（F49，D24）
//
// 手册正文里出现的代码只有在“资源包故障代码表里存在”时才显示成标签，
// 所以这里按资源包读一次代码表并缓存；换资源包时调用 resetFaultCodeSet。

import { listFaultCodes } from "./api";

let cached: Set<string> | null = null;
let loading: Promise<Set<string>> | null = null;
let generation = 0;

/** 读故障代码表（同一资源包只查一次）；失败时返回空集合，正文按普通文字显示 */
export function loadFaultCodeSet(): Promise<Set<string>> {
  if (cached) return Promise.resolve(cached);
  if (loading) return loading;
  const gen = generation;
  loading = listFaultCodes(null, null, 5000)
    .then((hits) => {
      const codes = new Set(hits.map((hit) => hit.code));
      if (gen === generation) cached = codes;
      return codes;
    })
    .catch(() => {
      if (gen === generation) cached = new Set<string>();
      return cached ?? new Set<string>();
    })
    .finally(() => {
      if (gen === generation) loading = null;
    });
  return loading;
}

/** 换资源包时清掉缓存 */
export function resetFaultCodeSet(): void {
  generation += 1;
  cached = null;
  loading = null;
}
