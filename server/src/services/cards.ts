/**
 * 卡密相关的业务规则。按主题拆在 cards/ 目录下，这里把对外用到的名字统一转出，
 * 其它模块仍然从 services/cards.js 导入。
 */
export { generateCards } from './cards/generate.js';
export type { GenerateOptions } from './cards/generate.js';
export { IMPORT_KEY_RE, importCards } from './cards/import.js';
export type { ImportCardItem, ImportResult } from './cards/import.js';
export { bulkAddTime } from './cards/add-time.js';
export type { BulkAddTimeInput } from './cards/add-time.js';
export {
  updateInfo,
  assertAppUsable,
  liftExpiredBan,
  assertCardAlive,
  remainingSeconds,
  sweepBans,
} from './cards/checks.js';
export { loginCard } from './cards/login.js';
export type { LoginInput } from './cards/login.js';
export { trialLogin } from './cards/trial.js';
export { assertSessionAlive, heartbeat } from './cards/heartbeat.js';
export { queryCard, reportTamper } from './cards/query.js';
export type { QueryStatus } from './cards/query.js';
export { unbindCard, unbindAllDevices, effectiveMaxUnbinds, unbindDevice, rebindDevice } from './cards/unbind.js';
export { opTag, agentMayUndo, freezeCard, unfreezeCard, freezeApp, unfreezeApp } from './cards/freeze.js';
export { batchCardAction } from './cards/batch.js';
export type { CardAction } from './cards/batch.js';
export { compareVersion } from './card-state.js';
export * from './card-query.js';
