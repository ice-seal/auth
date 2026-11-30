/**
 * 管理后台 —— admin / super_admin 的写接口：应用、卡种、卡密、变量、公告、云函数、资源文件、留言、黑白名单、代理。
 * 调用方（routes/admin.ts）已经在这个作用域上挂了 requireAdmin('super_admin', 'admin')。契约见 docs/ADMIN-API.md。
 */
import type { FastifyInstance } from 'fastify';
import { appsWriteRoutes } from './write/apps.js';
import { cardsWriteRoutes } from './write/cards.js';
import { contentWriteRoutes } from './write/content.js';
import { noticesWriteRoutes } from './write/notices.js';
import { blacklistWriteRoutes } from './write/blacklist.js';
import { agentsWriteRoutes } from './write/agents.js';

export async function writeRoutes(priv: FastifyInstance): Promise<void> {
  await appsWriteRoutes(priv);
  await cardsWriteRoutes(priv);
  await contentWriteRoutes(priv);
  await noticesWriteRoutes(priv);
  await blacklistWriteRoutes(priv);
  await agentsWriteRoutes(priv);
}
