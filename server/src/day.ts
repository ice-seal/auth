/**
 * 看板上的「今天」按看的人所在的时区算。
 * 按服务器的本地时区分桶的话，和前端按浏览器时区标的小时对不上：服务器在 UTC、管理员在东八区时，激活量整体早 8 个小时，「今天」在上午 8 点才清零。
 * tzOffset = 浏览器的 Date.getTimezoneOffset()（分钟，UTC 减本地；东八区是 -480）。没给或不合法时退回服务器的时区。
 * 返回今天 0 点的时间戳，以及把某一天的 0 点格式化成「月/日」的函数。
 */
export function clientDay(tzOffset: string | number | undefined): {
  start: number;
  label: (dayStartMs: number) => string;
} {
  const n =
    typeof tzOffset === 'number'
      ? tzOffset
      : tzOffset !== undefined && /^-?\d{1,4}$/.test(tzOffset)
        ? Number(tzOffset)
        : NaN;
  const off = Number.isInteger(n) && Math.abs(n) <= 900 ? n : new Date().getTimezoneOffset();
  const shift = off * 60_000;
  const start = Math.floor((Date.now() - shift) / 86400_000) * 86400_000 + shift;
  return {
    start,
    label: (ms) => {
      const d = new Date(ms - shift);
      return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    },
  };
}
