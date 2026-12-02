import { CORRELATION_ID_HEADER, Metadata, status, tentativaDe } from '@academico/contratos-grpc';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { Observable, catchError, tap, throwError } from 'rxjs';
import { log } from './log';

function descreverErro(err: unknown): string {
  if (err instanceof RpcException) {
    const { code, message } = err.getError() as { code: status; message: string };
    return `${status[code]} ${message}`;
  }
  const e = err as { name?: string; code?: unknown; message?: string; cause?: { code?: unknown } };
  const codigo = e.code ?? e.cause?.code ?? e.name ?? 'erro';
  return `FALHA ${String(codigo)} ${e.message?.split('\n')[0] ?? ''}`.trim();
}

@Injectable()
export class LogInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const rpc = ctx.switchToRpc();
    const metodo = ctx.getHandler().name;
    const metadata = rpc.getContext<Metadata>();
    const cid = String(metadata.get(CORRELATION_ID_HEADER)[0] ?? '-');
    const tentativa = tentativaDe(metadata);
    const campos = { cid, tentativa };
    const nota = tentativa > 1 ? ` (tentativa ${tentativa})` : '';
    const inicio = Date.now();

    log(`--> ${metodo} cid=${cid}${nota} ${JSON.stringify(rpc.getData())}`, campos);
    return next.handle().pipe(
      tap((resposta) => log(`<== ${metodo} cid=${cid}${nota} OK ${Date.now() - inicio}ms ${JSON.stringify(resposta)}`, campos)),
      catchError((err: unknown) => {
        log(`<== ${metodo} cid=${cid}${nota} ${descreverErro(err)} ${Date.now() - inicio}ms`, { ...campos, severidade: 'WARNING' });
        return throwError(() => err);
      }),
    );
  }
}
