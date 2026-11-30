# AuthSys 管理后台 / 代理后台（admin-web）

管理后台和代理后台的前端源码：Vue 3 + Vite + TypeScript + Element Plus。发布包和一键安装里带的是已经构建好的；只有想改界面、或者从源码运行时，才需要自己构建。

它调用的后台接口见 [docs/ADMIN-API.md](../docs/ADMIN-API.md)。

## 构建

用跑服务端的那个 Node.js 即可（>= 22.13）。在本目录执行：

```bash
npm install
npm run build        # 类型检查 + 构建，产物在 dist/
```

- 产物在 `admin-web/dist`。服务端启动时自动把它托管到 `/admin/`，不用另外配置；产物放在别处时，在 `server/.env` 用 `ADMIN_WEB_DIST` 指过去。
- 构建时会读取 `../server/src/limits.ts`（表单的输入上限和服务端共用一份），所以要在完整的仓库目录里构建，不能把 `admin-web` 单独拿出去。
- 构建完访问：管理后台 `http://127.0.0.1:8080/admin/#/login`，代理后台 `http://127.0.0.1:8080/admin/#/agent/login`。

## 改界面时用开发服务器

```bash
npm run dev          # http://localhost:5173/admin/
```

开发服务器把 `/admin/api`、`/agent/api`、`/install/api` 代理到 `http://127.0.0.1:8080`（先把服务端跑起来），可用环境变量覆盖：`AUTHSYS_BACKEND=http://127.0.0.1:9000 npm run dev`。

因为走同源代理，开发时**不需要**在服务端配置 CORS；`server/.env` 的 `CORS_ORIGIN` 只在前端由另一个域名 / 端口直接跨域访问服务端时才需要设置。

- 管理员登录：`http://localhost:5173/admin/#/login`
- 代理登录：`http://localhost:5173/admin/#/agent/login`

其他命令：`npm run type-check` 只做类型检查，`npm run preview` 本地预览 `dist/`。

## 自己托管 dist

通常不需要：服务端已经托管了。要用 Nginx 等直接提供静态文件时注意：

1. 构建产物里所有资源路径都以 `/admin/` 开头，把 `dist/` 作为静态目录挂到 `/admin/`（`/admin/` 返回 `dist/index.html`，`/admin/assets/*` 返回静态文件）；
2. `/admin/api/*`、`/agent/api/*`、`/install/api/*` 要转给服务端，并且优先于静态目录匹配；
3. 路由是 hash 模式（`/admin/#/...`），不需要 history fallback。
