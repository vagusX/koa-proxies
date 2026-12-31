import proxy = require('../..');
import defaultProxy from '../..';
import Koa = require('koa');

// Existing imports, public option aliases and bypass callbacks stay valid.
const baseOptions: proxy.IBaseKoaProxiesOptions = { target: 'http://localhost:8000' };
const optionsFunction: proxy.IKoaProxiesOptionsFunc = () => false;
const options: proxy.IKoaProxiesOptions = baseOptions;
const middleware: Koa.Middleware = proxy('/api', options);
proxy('/api', optionsFunction);
proxy('/api', () => false);
defaultProxy('/api', baseOptions);
proxy('/api', {
  target: 'http://localhost:8000',
  logs: ctx => { const method: string = ctx.method; }
});

interface State { userId: string }
interface Context { tenant: string }

const typedMiddleware = proxy<State, Context>('/api/:id', (params, ctx) => {
  const id: string = params.id;
  const userId: string = ctx.state.userId;
  const tenant: string = ctx.tenant;
  // @ts-expect-error Custom state fields must retain their declared types.
  ctx.state.userId.toFixed(2);
  // @ts-expect-error Misspelled state fields must be rejected.
  ctx.state.userID;
  // @ts-expect-error Custom context fields must retain their declared types.
  ctx.tenant.toFixed(2);
  if (!id) return false;
  return {
    target: 'http://localhost:8000/' + tenant + '/' + userId,
    logs: logContext => {
      const loggedUser: string = logContext.state.userId;
      const loggedTenant: string = logContext.tenant;
      // @ts-expect-error Log callbacks must receive the custom context too.
      logContext.state.userId.toFixed(2);
    }
  };
});
// Protect the returned middleware's context, not just the callback parameters.
declare const returnedContext: Parameters<typeof typedMiddleware>[0];
const returnedUserId: string = returnedContext.state.userId;
const returnedTenant: string = returnedContext.tenant;
// @ts-expect-error Returned middleware must preserve custom state types.
returnedContext.state.userId.toFixed(2);
// @ts-expect-error Returned middleware must reject misspelled state fields.
returnedContext.state.userID;
// @ts-expect-error Returned middleware must preserve custom context types.
returnedContext.tenant.toFixed(2);

const typedApp = new Koa<State, Context>();
typedApp.use(typedMiddleware);
typedApp.use(middleware);

proxy<State, Context>('/api', {
  target: 'http://localhost:8000',
  logs: ctx => {
    const tenant: string = ctx.tenant;
    // @ts-expect-error Object-form options also receive the custom state.
    ctx.state.userId.toFixed(2);
  }
});

type TypedContext = Parameters<Koa.Middleware<State, Context>>[0];
const typedBase: proxy.IBaseKoaProxiesOptions<TypedContext> = {
  target: 'http://localhost:8000',
  logs: ctx => { const id: string = ctx.state.userId; }
};
const typedFunction: proxy.IKoaProxiesOptionsFunc<TypedContext> = () => false;
const typedOptions: proxy.IKoaProxiesOptions<TypedContext> = typedBase;
proxy<State, Context>('/api', typedOptions);
proxy<State, Context>('/api', typedFunction);

import { PassThrough } from 'stream';
import Server = require('http-proxy');

const server: Server = proxy.proxy;
proxy('/api', 'http://localhost:8000');
proxy('/api', () => 'http://localhost:8000');
proxy<State, Context>('/api', {
  target: 'https://example.com',
  proxyTimeout: 2000,
  timeout: 5000,
  xfwd: true,
  secure: true,
  ignorePath: false,
  prependPath: true,
  buffer: new PassThrough(),
  cookieDomainRewrite: { '*': '' },
  selfHandleResponse: false,
  rewrite: (path, ctx) => {
    // @ts-expect-error The custom context is available in rewrite.
    ctx.tenant.toFixed(2);
    return '/' + ctx.state.userId + path;
  },
  events: {
    proxyReq: (outgoing, req, res, options) => {
      const timeout: number | undefined = options.proxyTimeout;
    }
  }
});
// @ts-expect-error Native http-proxy option types are enforced.
proxy('/api', { target: 'http://localhost:8000', proxyTimeout: '1s' });
// @ts-expect-error Native options must not make the target optional.
proxy('/api', { changeOrigin: true });

proxy('/api', async () => false as const);
proxy('/api', async () => 'http://localhost:8000');
proxy<State, Context>('/api/:id', async (params, ctx) => {
  if (ctx.tenant === 'local') return false;
  return {
    target: 'https://example.com/' + params.id,
    rewrite: (path, context) => '/' + context.state.userId + path
  };
});
// @ts-expect-error Async callbacks must resolve to valid options or false.
proxy('/api', async () => 42);
// @ts-expect-error Only false bypasses the proxy.
proxy('/api', async () => true);

import { createServer } from 'http';
const wsRoute = proxy('/socket', {
  target: 'ws://localhost:9090',
  ws: true,
  events: {
    proxyReqWs: (outgoing, req, socket, options, head) => {
      outgoing.setHeader('x-client', req.headers.host || '');
      const size: number = head.length;
    },
    wsError: (error, req, socket) => socket.destroy(error)
  }
});
const httpServer = createServer(typedApp.callback());
httpServer.on('upgrade', wsRoute.upgrade);
httpServer.on('upgrade', proxy.upgrade(typedApp, wsRoute, typedMiddleware));
// @ts-expect-error Ordinary Koa middleware does not handle upgrades.
proxy.upgrade(typedApp, middleware);

proxy('/users/:id/:page?', async (params, ctx) => {
  const id: string = params.id;
  const page: string | undefined = params.page;
  // @ts-expect-error Optional captures may be absent.
  params.page.toUpperCase();
  // @ts-expect-error Misspelled route keys must be rejected.
  params.userId;
  return 'http://localhost/' + id;
});
proxy('/files/:path+', params => {
  const parts: string[] = params.path;
  // @ts-expect-error Repeated parameters are arrays.
  params.path.toUpperCase();
  return false;
});
proxy('/files/:path*', params => {
  const parts: string[] | undefined = params.path;
  // @ts-expect-error Zero repetitions omit the parameter.
  params.path.join('/');
  return false;
});
// Mixed captures are only partially described by the route grammar.
// In particular, @ ends a parameter name at runtime.
proxy('/users/:name@:domain', params => params.name + params.domain);
proxy('/users/:name@local', params => params.name);
proxy('/users/:name.json', params => params.name);
proxy('/files/:parts+/file-:id', params => params.parts.join('/') + params.id);
declare const dynamic: string;
proxy(dynamic, params => params.any);
proxy(/(.*)/, params => params[0]);
proxy(['/one/:x', '/two/:y'], params => params.x || params.y);
proxy('/items/:id(\\d+)', params => params.id);
