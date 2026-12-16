// 避免把历史模型名误显示为产品型号。
import { getRecord } from "./api";
import type { RecordSummary } from "./types";
/** 记录 id → 是不是 AI 回答（records.model 对 AI 记录是大模型名，不是产品型号） */
const aiRecordCache = new Map<number, boolean>();

/**
 * 去掉 AI 记录里的 model（deepseek-chat 之类）。RecordSummary 没有 mode，
 * 所以对有 model、且不是资源包系列的记录读一次完整记录来判断；结果按 id 缓存。
 */
export async function hideAiModelNames(records: RecordSummary[], knownSeries: string[] = []): Promise<RecordSummary[]> {
  return Promise.all(
    records.map(async (rec) => {
      if (!rec.model || knownSeries.includes(rec.model)) return rec;
      let isAi = aiRecordCache.get(rec.id);
      if (isAi === undefined) {
        try {
          isAi = (await getRecord(rec.id))?.mode === "ai";
          aiRecordCache.set(rec.id, isAi);
        } catch {
          isAi = false;
        }
      }
      return isAi ? { ...rec, model: null } : rec;
    })
  );
}

