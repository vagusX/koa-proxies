import { IncomingMessage, ServerResponse, ClientRequest } from 'http';
import { Duplex } from 'stream';
import * as Koa from 'koa';
import Server = require('http-proxy');

// Preserve inference for existing options before considering the generic overload.
declare function KoaProxies<Path extends KoaProxies.PathPattern>(
  path: Path,
  options: KoaProxies.IKoaProxiesOptions<Koa.Context, KoaProxies.RouteParams<Path>>
): Koa.Middleware & KoaProxies.Upgradeable;
declare function KoaProxies<StateT = Koa.DefaultState, ContextT = Koa.DefaultContext>(
  path: KoaProxies.PathPattern,
  options: KoaProxies.IKoaProxiesOptions<Parameters<Koa.Middleware<StateT, ContextT>>[0]>
): Koa.Middleware<StateT, ContextT> & KoaProxies.Upgradeable;

declare namespace KoaProxies {
  const proxy: Server;
  type UpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => Promise<void>;
  interface Upgradeable {
    upgrade: UpgradeHandler;
  }
  function upgrade(app: Koa<any, any>, first: Upgradeable, ...others: Upgradeable[]): UpgradeHandler;

  interface IBaseKoaProxiesOptions<FullContextT = Koa.Context> extends Server.ServerOptions {
    target: string;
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

  type PathPattern = string | RegExp | (string | RegExp)[];
  type Params = Record<string, string>;
  type Segment<S extends string> =
    S extends `:${string}${':' | '.' | '-'}${string}` ? Params :
    S extends `:${infer Name}?` ? Partial<Record<Name, string>> :
    S extends `:${infer Name}*` ? Partial<Record<Name, string[]>> :
    S extends `:${infer Name}+` ? Record<Name, string[]> :
    S extends `:${infer Name}` ? Record<Name, string> :
    S extends `${string}${':' | '*'}${string}` ? Params : {};

  // Complex captures, mixed segments and dynamic routes retain legacy typing.
  type RouteParams<Path> = Path extends string
    ? string extends Path ? Params
      : Path extends `${string}${'(' | ')' | '\\'}${string}` ? Params
      : Path extends `${infer Head}/${infer Rest}` ? Segment<Head> & RouteParams<Rest>
      : Segment<Path>
    : Params;

  type OptionsResult<FullContextT> = IBaseKoaProxiesOptions<FullContextT> | string | false;

  type IKoaProxiesOptionsFunc<FullContextT = Koa.Context, ParamsT = Params> = (
    params: ParamsT, ctx: FullContextT
  ) => OptionsResult<FullContextT> | Promise<OptionsResult<FullContextT>>;

  type IKoaProxiesOptions<FullContextT = Koa.Context, ParamsT = Params> = string | IBaseKoaProxiesOptions<FullContextT> | IKoaProxiesOptionsFunc<FullContextT, ParamsT>;
}

export = KoaProxies;
