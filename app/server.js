#!/usr/bin/env node
'use strict';

/**
 * server.js —— 独立运行工作台（`wb gui` / `node app/server.js`）。
 * HTTP 逻辑在 handler.js；DSH 插件也复用同一个 handler。
 */

const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createHandler } = require('./handler');
const vault = require('./vault');

function parseArgs(argv) {
  const args = { port: Number(process.env.WB_PORT) || 62680, host: process.env.WB_HOST || '127.0.0.1', open: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') args.port = Number(argv[++i]);
    else if (a === '--host') args.host = argv[++i];
    else if (a === '--open' || a === '-o') args.open = true;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node app/server.js [--port 62680] [--host 127.0.0.1] [--open]');
      process.exit(0);
    }
  }
  if (!Number.isInteger(args.port) || args.port < 1 || args.port > 65535) {
    console.error('端口不合法');
    process.exit(1);
  }
  return args;
}

const args = parseArgs(process.argv);
const root = process.env.WB_ROOT || path.join(__dirname, '..');
const handler = createHandler({ root });
const server = http.createServer(handler);

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`端口 ${args.port} 已被占用。换一个：node app/server.js --port 62681`);
  else console.error(err);
  process.exit(1);
});

server.listen(args.port, args.host, () => {
  const url = `http://${args.host === '0.0.0.0' ? '127.0.0.1' : args.host}:${args.port}`;
  console.log(`工作台已启动  ${url}`);
  console.log(`数据目录      ${vault.rootDir()}`);
  if (process.env.WB_TOKEN) console.log('访问令牌      已启用（WB_TOKEN）');
  if (args.open) execFile('open', [url], () => {});
});
