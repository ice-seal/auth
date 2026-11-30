/**
 * 代理后台接口 /agent/api/*  —— 契约见 docs/ADMIN-API.md 第 2 节
 */
import type { FastifyInstance } from 'fastify';
import { requireAgent } from '../auth.js';
import { loginAgentRoutes } from './agent/login.js';
import { accountAgentRoutes } from './agent/account.js';
import { cardsAgentRoutes } from './agent/cards.js';
import { sessionsAgentRoutes } from './agent/sessions.js';
import { subAgentsAgentRoutes } from './agent/agents.js';

export async function agentRoutes(app: FastifyInstance): Promise<void> {
  await loginAgentRoutes(app);
  app.register(async (priv) => {
    priv.addHook('onRequest', requireAgent); // 鉴权放在解析请求体之前，匿名请求不花力气读 body
    await accountAgentRoutes(priv);
    await cardsAgentRoutes(priv);
    await sessionsAgentRoutes(priv);
    await subAgentsAgentRoutes(priv);
  });
}
