/**
 * 输入上限的唯一来源。
 *
 * 服务端的参数校验（zod schema）和后台前端的表单上限都读这一个文件：前端通过别名 `@limits` 直接引用它
 * （admin-web/vite.config.ts、tsconfig.json），所以两边不会各写各的、对不上——云函数超时、批量补时、
 * 导入卡密长度这类数字，前端和服务端各抄一份就会对不上。
 *
 * 约束：**这个文件不能 import 任何东西**（它会被打进前端包），只放常量。改一个上限 = 改这里一处，
 * 服务端和前端一起生效；记得同步 docs/ADMIN-API.md 里写了具体数字的地方。
 */
export const LIMITS = {
  /** 通用的备注 / 说明长度 */
  remarkMax: 200,
  /** 排序值的绝对值上限（卡种、公告、代理端公告） */
  sortAbsMax: 9999,

  app: {
    nameMax: 100,
    heartbeatIntervalMin: 5,
    heartbeatIntervalMax: 3600,
    /** -1 = 不限 */
    maxUnbindsMax: 10000,
    unbindDeductHoursMax: 100000,
    trialSecondsMin: 60,
    trialSecondsMax: 365 * 86400,
  },

  cardType: {
    nameMax: 50,
    /** 100 年 */
    durationSecondsMax: 100 * 365 * 86400,
    /** 单价（分），100 万元 */
    priceMax: 1_000_000_00,
    maxDevicesMax: 100,
    prefixMax: 8,
    freeUnbindsMax: 100,
    freeUnbindPeriodDaysMax: 3650,
    /** 计点卡种每张卡带的点数；0 = 不计点（纯计时卡） */
    pointsMax: 100_000_000,
  },

  cards: {
    /** 管理员一次生成的张数 */
    generateMax: 5000,
    /** 代理一次制卡的张数 */
    agentGenerateMax: 1000,
    /** 一次补时 / 扣时的小时数绝对值上限（10 年） */
    addTimeHoursAbsMax: 24 * 3650,
    noteMax: 200,
    /** 导入的卡号长度 */
    importKeyMin: 8,
    importKeyMax: 64,
    /** 后台一次补点 / 扣点的绝对值上限 */
    addPointsAbsMax: 100_000_000,
    /** 客户端一次扣点的上限 */
    consumeMax: 1_000_000,
  },

  /** 卡密数据（每张卡自己的一组键值） */
  cardData: {
    keysMax: 50,
    valueMax: 4096,
  },

  /** 应用公告与代理端公告 */
  notice: {
    titleMax: 200,
    contentMax: 20000,
  },

  cloudFunction: {
    timeoutMsMin: 100,
    timeoutMsMax: 3000,
    codeBytesMax: 64 * 1024,
    /** 每张卡每天最多调用次数的上限；0 表示不限 */
    dailyLimitMax: 1_000_000,
    /** 每次调用扣多少点（只对计点卡生效）；0 = 不扣 */
    costMax: 1_000_000,
  },

  message: {
    contentMax: 2000,
    replyMax: 2000,
    contactMax: 100,
  },

  agent: {
    nicknameMax: 50,
    noteMax: 500,
    maxSubAgentsMax: 10000,
  },
} as const;
