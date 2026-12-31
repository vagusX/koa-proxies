import { IncomingMessage, ServerResponse, ClientRequest } from 'http';
import { Duplex } from 'stream';
import * as Koa from 'koa';
import Server = require('http-proxy');

// Preserve inference for existing options before considering the generic overload.
declare function KoaProxies(path: string | RegExp | (string | RegExp)[], options: KoaProxies.IKoaProxiesOptions): Koa.Middleware & KoaProxies.Upgradeable;
declare function KoaProxies<StateT = Koa.DefaultState, ContextT = Koa.DefaultContext>(
  path: string | RegExp | (string | RegExp)[],
  options: KoaProxies.IKoaProxiesOptions<Parameters<Koa.Middleware<StateT, ContextT>>[0]>
): Koa.Middleware<StateT, ContextT> & KoaProxies.Upgradeable;

declare namespace KoaProxies {
  interface Completion {
    originalUrl: string;
    targetUrl?: string;
    statusCode: number;
    outcome: 'success' | 'error' | 'timeout' | 'aborted';
    duration: number;
    upstreamDuration?: number;
    bytesReceived?: number;
    error?: Error;
  }
  const proxy: Server;
  type UpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => Promise<void>;
  interface Upgradeable {
    upgrade: UpgradeHandler;
  }
  function upgrade(app: Koa<any, any>, first: Upgradeable, ...others: Upgradeable[]): UpgradeHandler;

  interface IBaseKoaProxiesOptions<FullContextT = Koa.Context> extends Server.ServerOptions {
    target: string;
    onComplete?: (result: Completion, ctx: FullContextT) => void;
    logs?: boolean | ((ctx: FullContextT, target: string) => void);
    rewrite?: (path: string, ctx: FullContextT) => string;
    events?: {
      error?: (error: any, req: IncomingMessage, res: ServerResponse) => void;
      proxyReq?: (proxyReq: ClientRequest, req: IncomingMessage, res: ServerResponse, options: Server.ServerOptions) => void;
      proxyReqWs?: (outgoing: ClientRequest, req: IncomingMessage, socket: Duplex, options: Server.ServerOptions, head: Buffer) => void;
      wsError?: (error: Error, req: IncomingMessage, socket: Duplex) => void;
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
