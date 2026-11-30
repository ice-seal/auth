/**
 * 从请求里取查询参数和路径参数。路由里统一用这几个函数，不直接写 `req.query as …` / `req.params as …`：
 * 类型断言只是告诉编译器「相信我」，运行时什么都不检查。
 */
import type { FastifyRequest } from 'fastify';

/**
 * 查询参数：每个键对应一个字符串。
 * 同一个键出现多次（`?a=1&a=2`）时 Fastify 给的是数组——直接当字符串用，后面一调用 `.trim()` 之类就抛异常、回 500。
 * 这里取最后一个值；不是字符串的一律当没给。
 */
export function queryOf(req: FastifyRequest): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  const raw = req.query;
  if (raw === null || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const one = Array.isArray(v) ? v[v.length - 1] : v;
    if (typeof one === 'string') out[k] = one;
  }
  return out;
}

/** 路径参数（`/apps/:appId` 里的 appId）。路由声明了的参数一定有值，所以类型里不带 undefined */
export function pathOf(req: FastifyRequest): Record<string, string> {
  return req.params as Record<string, string>;
}

/** 请求不合法时抛这个：统一的错误处理（index.ts）按 400 回 `{ code: 400, msg: 'bad request' }` */
function badRequest(): Error {
  return Object.assign(new Error('bad request'), { statusCode: 400 });
}

/**
 * 路径里的数字 id（`/cards/:id`）：必须是正整数，否则 400。
 * 不检查的话 `Number('abc')` 是 NaN、`Number('1e3')` 是 1000、`Number('')` 是 0，带着这些值去查库，结果取决于各处怎么写。
 */
export function idParam(req: FastifyRequest, name = 'id'): number {
  const raw = pathOf(req)[name];
  if (raw === undefined || !/^[1-9]\d{0,15}$/.test(raw)) throw badRequest();
  return Number(raw);
}
