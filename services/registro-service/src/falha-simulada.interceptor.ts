import { METODOS_COM_RETRY, Metadata, status, tentativaDe } from '@academico/contratos-grpc';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, throwError } from 'rxjs';
import { config } from './config';
import { erroGrpc } from './erros';

const COM_RETRY: readonly string[] = METODOS_COM_RETRY.registro;

// Demonstração de tolerância a falhas. FALHA_SIMULADA é editada no painel do Cloud Run:
//   off         comportamento normal
//   transitoria a 1ª tentativa de cada método com retry falha com UNAVAILABLE (como uma
//               instância reiniciando); o retry automático do cliente acerta na 2ª
//   total       todo método falha com UNAVAILABLE (serviço fora do ar)
// Na transitória, os métodos sem retry não falham: seria uma falha que nenhum cliente recupera.
@Injectable()
export class FalhaSimuladaInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const modo = config.falhaSimulada;
    const metodo = ctx.getHandler().name;
    const primeira = tentativaDe(ctx.switchToRpc().getContext<Metadata>()) === 1;

    const falhar = modo === 'total' || (modo === 'transitoria' && primeira && COM_RETRY.includes(metodo));
    if (!falhar) {
      return next.handle();
    }
    return throwError(() => erroGrpc(status.UNAVAILABLE, `Falha simulada (FALHA_SIMULADA=${modo})`));
  }
}
