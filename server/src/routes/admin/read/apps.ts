/** 应用：列表、程序指纹、风险信号、试用记录、版本历史（任何管理员角色） */
import type { FastifyInstance } from 'fastify';
import { RISK_THRESHOLDS, listFingerprints, riskCards } from '../../../services/protect.js';
import { all, count, getApp, type AppRow } from '../../../db.js';
import { listTrials } from '../../../services/cards.js';
import { listVersions } from '../../../services/apps.js';
import { onlineCount } from '../../../session.js';
import { ok, fail, paging } from '../shared.js';
import { pathOf, queryOf } from '../../request.js';

export async function appsReadRoutes(priv: FastifyInstance): Promise<void> {
  // ---- 只读查询 ----
  priv.get('/admin/api/apps', async () =>
    ok(
      all<AppRow>('SELECT * FROM apps ORDER BY id').map((r) => ({
        ...r,
        force_update: !!r.force_update,
        allow_multi_login: !!r.allow_multi_login,
        trial_enabled: !!r.trial_enabled,
        online: onlineCount(r.app_id),
        trials: count('SELECT COUNT(*) AS c FROM trials WHERE app_id = ?', r.app_id),
      })),
    ),
  );

  // 程序指纹列表；风险信号（最近 N 小时里可疑的卡，全部来自服务端自己的日志）
  priv.get('/admin/api/apps/:appId/fingerprints', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    return ok(listFingerprints(appId));
  });
  priv.get('/admin/api/risk', async (req) => {
    const q = queryOf(req);
    const hours = Math.max(1, Math.min(24 * 30, Math.floor(Number(q.hours)) || 24));
    return ok({ hours, thresholds: RISK_THRESHOLDS, items: riskCards(q.app_id || undefined, hours) });
  });

  priv.get('/admin/api/apps/:appId/trials', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    const q = queryOf(req);
    return ok(listTrials(appId, { q: q.q || undefined, status: q.status || undefined, ...paging(q) }));
  });

  // 版本更新历史
  priv.get('/admin/api/apps/:appId/versions', async (req, reply) => {
    const appId = pathOf(req).appId;
    if (!getApp(appId)) return fail(reply, 404, '应用不存在');
    return ok(listVersions(appId).map((v) => ({ ...v, force_update: !!v.force_update })));
  });
}
