/**
 * 云函数：
 * 管理员在后台给应用写一段 JS，客户端登录后按名字调用并传参，服务端执行后把返回值发回去。
 * 用途是把关键算法 / 校验放在服务端，客户端被破解也拿不到逻辑。
 *
 * 执行环境是 node:vm 的独立上下文。vm 不是针对脚本作者的安全沙箱（已知的逃逸路径都堵了，见 executeCode 的注释），脚本只有超级管理员能写，
 * 真正不可信的是客户端传来的 params，脚本里要自己校验。服务端限制：超时、参数与结果大小。
 */
import vm from 'node:vm';
import { types } from 'node:util';
import crypto from 'node:crypto';
import { one, all, run, getVars, addLog, type AppRow, type CardRow, type CloudFunctionRow } from '../db.js';
import { chargePoints, refundPoints } from './card-extras.js';
import { ApiError, E } from '../errors.js';

import { LIMITS } from '../limits.js';

export const FUNC_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_PARAMS_BYTES = 64 * 1024;
const MAX_RESULT_BYTES = 256 * 1024;
export const MAX_CODE_BYTES = LIMITS.cloudFunction.codeBytesMax;
/** 单次执行上限：脚本同步占用事件循环，太长会拖住所有客户端的心跳 */
export const MAX_TIMEOUT_MS = LIMITS.cloudFunction.timeoutMsMax;

/** 脚本里拿到的调用上下文（ctx） */
export interface CallContext {
  app_id: string;
  card_key: string; // 试用时为空串
  card_type: string;
  hwid: string;
  ip: string;
  is_trial: boolean;
  expire_at: number | null;
  now: number;
  /** 剩余点数（已扣过本次调用的）；不计点的卡与试用为 null */
  points: number | null;
  /** 这张卡的卡密数据（只读的一份） */
  card_data: Record<string, string>;
}

function getFunction(appId: string, name: string): CloudFunctionRow | undefined {
  return one<CloudFunctionRow>('SELECT * FROM cloud_functions WHERE app_id = ? AND name = ?', appId, name);
}

export function listFunctions(appId: string): CloudFunctionRow[] {
  return all<CloudFunctionRow>('SELECT * FROM cloud_functions WHERE app_id = ? ORDER BY name', appId);
}

function hostHelpers() {
  // 暴露给脚本的工具函数；都是纯函数，不碰数据库。只收发原始值（字符串 / 数字）
  return {
    sha256: (s: string) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'),
    md5: (s: string) => crypto.createHash('md5').update(String(s), 'utf8').digest('hex'),
    hmacSha256: (key: string, s: string) =>
      crypto.createHmac('sha256', String(key)).update(String(s), 'utf8').digest('hex'),
    base64Encode: (s: string) => Buffer.from(String(s), 'utf8').toString('base64'),
    base64Decode: (s: string) => Buffer.from(String(s), 'base64').toString('utf8'),
    randomHex: (n: number) => crypto.randomBytes(Math.max(1, Math.min(64, Number(n) || 16))).toString('hex'),
  };
}

export interface RunOutcome {
  result: unknown;
  ms: number;
}

/**
 * 执行一段云函数代码。代码里必须定义 `function main(params, ctx)`，返回值须可 JSON 序列化。
 * 抛错 / 超时 / 结果过大 → ApiError(FUNC_ERROR)。
 */
/**
 * 从脚本抛到宿主的值里取错误信息，不执行任何脚本代码：
 * 抛出来的可能是 Proxy（陷阱里死循环）或 message 是 getter 的对象，宿主随手读一下属性就会在超时保护之外卡死。
 * 只认「非 Proxy 的原生 Error 且 message 是自有数据属性」和字符串，其余一律给泛化文案。
 */
function safeThrownMessage(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e !== null && typeof e === 'object' && !types.isProxy(e) && types.isNativeError(e)) {
    const d = Object.getOwnPropertyDescriptor(e, 'message');
    if (d && typeof d.value === 'string') return d.value;
  }
  return '脚本抛出了异常';
}

export function executeCode(
  appId: string,
  code: string,
  params: unknown,
  ctx: CallContext,
  timeoutMs: number,
): RunOutcome {
  timeoutMs = Math.max(LIMITS.cloudFunction.timeoutMsMin, Math.min(MAX_TIMEOUT_MS, timeoutMs));
  // 沙箱与宿主之间只传「原始值」：
  // 1. 上下文对象没有原型（Object.create(null)）。用普通对象的话，原型链连着宿主的 Object.prototype，
  //    脚本里一句 constructor.constructor('return process')() 就拿到了宿主的 Function。
  // 2. params / ctx 以 JSON 字符串进沙箱，在沙箱里用它自己的 JSON.parse 还原。
  // 3. 工具函数用沙箱内的函数包一层：进宿主前把参数转成字符串 / 数字，宿主抛的异常在沙箱里换成沙箱自己的 Error
  //    （否则 catch 到的宿主 TypeError 的 constructor.constructor 又是宿主的 Function）。
  // 4. 返回值在沙箱里 JSON.stringify，异常在沙箱里转成字符串，脚本最后只交出一个字符串（'1' + JSON 或 '0' + 错误信息）。
  //    宿主不碰脚本的任何对象：返回值上的 getter / toJSON、异常对象上的陷阱都在超时保护之内执行。
  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.__paramsJson = JSON.stringify(params === undefined ? null : params) ?? 'null';
  sandbox.__ctxJson = JSON.stringify({ ...ctx, vars: getVars(appId) });
  const helpers = hostHelpers();
  const helperNames = Object.keys(helpers) as (keyof typeof helpers)[];
  // microtaskMode: 'afterEvaluate'：脚本排进去的 Promise 回调也在本次执行内跑完并受 timeout 约束，不会留到主循环里死循环
  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  });
  const wrap = vm.runInContext(
    `(() => { const S = String, E = Error; return (h) => function (a, b) {
       try { return S(h(typeof a === 'number' ? a : S(a), b === undefined ? undefined : S(b))); }
       catch (e) { throw new E('ctx 工具函数调用失败（参数要是字符串或数字）'); }
     }; })()`,
    context,
  ) as (h: (...a: unknown[]) => unknown) => unknown;
  for (const name of helperNames) sandbox['__h_' + name] = wrap(helpers[name] as (...a: unknown[]) => unknown);
  const ctxExpr = `Object.freeze(Object.assign(JSON.parse(__ctxJson), { ${helperNames.map((n) => `${n}: __h_${n}`).join(', ')} }))`;
  const source = `"use strict";
const __stringify = JSON.stringify, __S = String, __E = Error;
const console = Object.freeze({ log() {}, error() {}, warn() {}, info() {} });
const __params = JSON.parse(__paramsJson);
const __ctx = ${ctxExpr};
${code}
;(function () {
  try {
    if (typeof main !== 'function') throw new __E('脚本没有定义 main(params, ctx)');
    const r = main(__params, __ctx);
    const j = __stringify(r === undefined ? null : r);
    return '1' + (typeof j === 'string' ? j : 'null');
  } catch (e) {
    let m = '脚本抛出了异常';
    try { m = __S(e !== null && typeof e === 'object' && e.message !== undefined ? e.message : e); } catch (_) { /* 取不到就用泛化文案 */ }
    return '0' + m;
  }
})()`;
  const t0 = Date.now();
  let value: unknown;
  try {
    value = vm.runInContext(source, context, {
      timeout: timeoutMs,
      filename: 'cloud-function.js',
      displayErrors: false,
    });
  } catch (e) {
    // 走到这里的只有：语法错误、超时（宿主生成的 Error），或脚本在 main 之外的顶层直接 throw
    const raw = safeThrownMessage(e);
    const msg = raw.includes('Script execution timed out') ? `执行超时（${timeoutMs} ms）` : raw;
    throw new ApiError(E.FUNC_ERROR, '云函数执行出错：' + msg.slice(0, 200));
  }
  // typeof 与字符串下标都不会执行脚本代码
  if (typeof value !== 'string' || (value[0] !== '0' && value[0] !== '1'))
    throw new ApiError(E.FUNC_ERROR, '云函数没有正常返回');
  if (value[0] === '0') throw new ApiError(E.FUNC_ERROR, '云函数执行出错：' + value.slice(1, 201));
  const text = value.slice(1);
  if (Buffer.byteLength(text, 'utf8') > MAX_RESULT_BYTES)
    throw new ApiError(E.FUNC_ERROR, `云函数返回值过大（上限 ${MAX_RESULT_BYTES / 1024} KB）`);
  let result: unknown;
  try {
    result = JSON.parse(text);
  } catch {
    throw new ApiError(E.FUNC_ERROR, '云函数返回值无法序列化为 JSON');
  }
  return { result, ms: Date.now() - t0 };
}

/** 服务器本地日期的序号：每日限量在本地 0 点重置 */
function dayIndex(now: number): number {
  return Math.floor((now - new Date(now).getTimezoneOffset() * 60_000) / 86400_000);
}

/**
 * 每日限量：函数设了 daily_limit 时，每张卡（试用会话按 IP）每天最多调用这么多次，超出返回 1028。
 * 防的是「有一张真卡的人把各种输入都试一遍，把算法的结果表抄走」——云函数的价值就在于结果录不完，限量让它真的录不完。
 * 执行失败的调用也计数（否则可以用必然出错的参数无限探测）。每张卡每天第一次超量时记一条 func_limit 日志，进风险列表。
 */
function consumeQuota(fn: CloudFunctionRow, ctx: CallContext): void {
  if (fn.daily_limit <= 0) return;
  // 试用会话按 IP 计，不按机器码：机器码是客户端自己报的，换一个就是一份新额度，免费用户反而比付费卡调得多
  const subject = ctx.card_key || 'trial-ip:' + ctx.ip;
  const day = dayIndex(ctx.now);
  run(
    `INSERT INTO function_calls (function_id, subject, day, n) VALUES (?,?,?,1)
       ON CONFLICT(function_id, subject, day) DO UPDATE SET n = n + 1`,
    fn.id,
    subject,
    day,
  );
  const n = one<{ n: number }>(
    'SELECT n FROM function_calls WHERE function_id = ? AND subject = ? AND day = ?',
    fn.id,
    subject,
    day,
  )!.n;
  if (n <= fn.daily_limit) return;
  if (n === fn.daily_limit + 1) {
    addLog('func_limit', {
      appId: ctx.app_id,
      cardKey: ctx.card_key || null,
      ip: ctx.ip,
      detail: { name: fn.name, limit: fn.daily_limit, hwid: ctx.hwid, trial: ctx.is_trial || undefined },
    });
  }
  throw new ApiError(E.FUNC_LIMIT);
}

/** 清掉 7 天前的调用计数（只有当天的有用，多留几天是为了排查） */
export function pruneFunctionCalls(now = Date.now()): number {
  return Number(run('DELETE FROM function_calls WHERE day < ?', dayIndex(now) - 7).changes);
}

/**
 * 客户端调用：按名字找函数，执行，记录统计。
 * 函数设了「每次调用扣点」（cost）时先扣点再执行：计点卡扣 cost 点，不够返回 1029；计时卡不扣；
 * 试用会话（card 为 null）不能调用。脚本执行出错时把扣的点还回去——出错不是用户的问题。
 */
export function callFunction(
  app: AppRow,
  name: string,
  params: unknown,
  ctx: CallContext,
  card: CardRow | null,
): RunOutcome & { points: number | null } {
  const fn = getFunction(app.app_id, name);
  if (!fn || !fn.enabled) throw new ApiError(E.FUNC_NOT_FOUND);
  if (Buffer.byteLength(JSON.stringify(params ?? null), 'utf8') > MAX_PARAMS_BYTES)
    throw new ApiError(E.BAD_REQUEST, `参数过大（上限 ${MAX_PARAMS_BYTES / 1024} KB）`);
  consumeQuota(fn, ctx);
  let charged = 0;
  let points = ctx.points;
  if (fn.cost > 0) {
    if (!card) throw new ApiError(E.POINTS_EXHAUSTED, '试用不能使用需要扣点的功能');
    const left = chargePoints(card, fn.cost);
    if (left !== null) {
      charged = fn.cost;
      points = left;
      addLog('points_consume', {
        appId: app.app_id,
        cardKey: card.card_key,
        ip: ctx.ip,
        detail: { amount: fn.cost, left, func: fn.name },
      });
    }
  }
  try {
    const out = executeCode(app.app_id, fn.code, params, { ...ctx, points }, fn.timeout_ms);
    run(
      'UPDATE cloud_functions SET call_count = call_count + 1, last_called_at = ?, last_error = NULL WHERE id = ?',
      ctx.now,
      fn.id,
    );
    return { ...out, points };
  } catch (e) {
    if (e instanceof ApiError && e.code === E.FUNC_ERROR) {
      if (charged > 0 && card) {
        refundPoints(card.id, charged);
        addLog('points_refund', {
          appId: app.app_id,
          cardKey: card.card_key,
          ip: ctx.ip,
          detail: { amount: charged, func: fn.name },
        });
      }
      run(
        'UPDATE cloud_functions SET call_count = call_count + 1, last_called_at = ?, last_error = ? WHERE id = ?',
        ctx.now,
        e.message.slice(0, 500),
        fn.id,
      );
      // 详细错误只留在后台 last_error；客户端只收到泛化的 1025，不泄露脚本内部（在线测试接口仍返回详情）
      throw new ApiError(E.FUNC_ERROR);
    }
    throw e;
  }
}
