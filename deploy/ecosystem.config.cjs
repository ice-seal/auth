// pm2 示例：在 server 目录执行  pm2 start ../deploy/ecosystem.config.cjs && pm2 save
module.exports = {
  apps: [
    {
      name: 'authsys',
      cwd: __dirname + '/../server',
      script: 'dist/index.js',
      instances: 1, // 会话在内存里，只能单实例
      // 停止 / 重启时先发 'shutdown' 消息（Windows 上没有信号），服务端处理完在途请求、把在线会话存进数据库再退出，
      // 下次启动恢复，在线客户端不掉线。最多等 10 秒，超时 pm2 才强杀
      shutdown_with_message: true,
      kill_timeout: 10000,
      autorestart: true,
      max_memory_restart: '512M',
      env: { NODE_ENV: 'production', AUTHSYS_SUPERVISOR: 'pm2' }, // 有托管，安装向导改了反代设置时服务端自己重启
    },
  ],
};
