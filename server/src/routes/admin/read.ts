/**
 * 管理后台 —— 任意管理员角色（含 viewer）可用的接口：服务端信息、统计、各种只读查询、在线会话、viewer 也能做的有限操作。
 * 调用方（routes/admin.ts）已经在这个作用域上挂了 requireAdmin()。契约见 docs/ADMIN-API.md。
 */
import type { FastifyInstance } from 'fastify';
import { accountReadRoutes } from './read/account.js';
import { statsReadRoutes } from './read/stats.js';
import { appsReadRoutes } from './read/apps.js';
import { cardsReadRoutes } from './read/cards.js';
import { contentReadRoutes } from './read/content.js';
import { noticesReadRoutes } from './read/notices.js';
import { blacklistReadRoutes } from './read/blacklist.js';
import { agentsReadRoutes } from './read/agents.js';
import { sessionsReadRoutes } from './read/sessions.js';

export async function readRoutes(priv: FastifyInstance): Promise<void> {
  await accountReadRoutes(priv);
  await statsReadRoutes(priv);
  await appsReadRoutes(priv);
  await cardsReadRoutes(priv);
  await contentReadRoutes(priv);
  await noticesReadRoutes(priv);
  await blacklistReadRoutes(priv);
  await agentsReadRoutes(priv);
  await sessionsReadRoutes(priv);
}
