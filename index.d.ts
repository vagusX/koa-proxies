import { IncomingMessage, ServerResponse, ClientRequest } from 'http';
import * as Koa from 'koa';
import Server = require('http-proxy');

// Preserve inference for existing options before considering the generic overload.
declare function KoaProxies(path: string | RegExp | (string | RegExp)[], options: KoaProxies.IKoaProxiesOptions): Koa.Middleware;
declare function KoaProxies<StateT = Koa.DefaultState, ContextT = Koa.DefaultContext>(
  path: string | RegExp | (string | RegExp)[],
  options: KoaProxies.IKoaProxiesOptions<Parameters<Koa.Middleware<StateT, ContextT>>[0]>
): Koa.Middleware<StateT, ContextT>;

declare namespace KoaProxies {
  const proxy: Server;

  interface IBaseKoaProxiesOptions<FullContextT = Koa.Context> extends Server.ServerOptions {
    target: string;
    logs?: boolean | ((ctx: FullContextT, target: string) => void);
    rewrite?: (path: string, ctx: FullContextT) => string;
    events?: {
      error?: (error: any, req: IncomingMessage, res: ServerResponse) => void;
      proxyReq?: (proxyReq: ClientRequest, req: IncomingMessage, res: ServerResponse, options: Server.ServerOptions) => void;
      proxyRes?: (proxyRes: IncomingMessage, req: IncomingMessage, res: ServerResponse) => void;
    }
  }

  type OptionsResult<FullContextT> = IBaseKoaProxiesOptions<FullContextT> | string | false;

  type IKoaProxiesOptionsFunc<FullContextT = Koa.Context> = (
    params: { [key: string]: string }, ctx: FullContextT
  ) => OptionsResult<FullContextT> | Promise<OptionsResult<FullContextT>>;

  type IKoaProxiesOptions<FullContextT = Koa.Context> = string | IBaseKoaProxiesOptions<FullContextT> | IKoaProxiesOptionsFunc<FullContextT>;
}

export = KoaProxies;
