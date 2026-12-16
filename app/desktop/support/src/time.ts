// 时间处理工具函数

/**
 * 生成带当前本地时区偏移的 ISO 时间字符串
 * 例如：2026-10-21T14:05:09+08:00
 */
export function localIsoNow(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  const seconds = String(now.getSeconds()).padStart(2, "0");

  const tzOffsetMinutes = -now.getTimezoneOffset();
  const sign = tzOffsetMinutes >= 0 ? "+" : "-";
  const absOffset = Math.abs(tzOffsetMinutes);
  const offsetHours = String(Math.floor(absOffset / 60)).padStart(2, "0");
  const offsetMinutes = String(absOffset % 60).padStart(2, "0");

  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}${sign}${offsetHours}:${offsetMinutes}`;
}

/**
 * 格式化最近排查记录的简短日期
 * 从 created_at (例如 2026-10-21T14:05:09+08:00) 截取为 "10-21 14:05"
 */
export function formatShortDate(createdAt: string): string {
  if (createdAt && createdAt.length >= 16) {
    const mAndD = createdAt.slice(5, 10);
    const time = createdAt.slice(11, 16);
    return `${mAndD} ${time}`;
  }
  return createdAt || "";
}

/**
 * 格式化工作台列表时间
 * 当天的记录显示 "HH:MM"，其他日期显示 "MM/DD"
 * 直接截取 created_at 字符串，不做时区换算（和 formatShortDate 一致）
 * "当天"用 localIsoNow().slice(0, 10) 比较
 */
export function formatListTime(createdAt: string): string {
  if (createdAt && createdAt.length >= 16) {
    const today = localIsoNow().slice(0, 10);
    const itemDate = createdAt.slice(0, 10);
    if (itemDate === today) {
      return createdAt.slice(11, 16);
    }
    return `${createdAt.slice(5, 7)}/${createdAt.slice(8, 10)}`;
  }
  return createdAt || "";
}

/**
 * 格式化待你反馈列表时间
 * 当天显示 "今天 HH:MM"，其他日期显示 "MM/DD"
 */
export function formatFeedbackTime(createdAt: string): string {
  if (createdAt && createdAt.length >= 16) {
    const today = localIsoNow().slice(0, 10);
    const itemDate = createdAt.slice(0, 10);
    if (itemDate === today) {
      return `今天 ${createdAt.slice(11, 16)}`;
    }
    return `${createdAt.slice(5, 7)}/${createdAt.slice(8, 10)}`;
  }
  return createdAt || "";
}
