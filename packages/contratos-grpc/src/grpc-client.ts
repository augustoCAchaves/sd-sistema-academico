import { join } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import type { MatriculaService } from './matricula';
import type { RegistroAcademicoService } from './registro';

export const PROTO_DIR = join(__dirname, '..', 'proto');
export const REGISTRO_PROTO = join(PROTO_DIR, 'registro.proto');
export const MATRICULA_PROTO = join(PROTO_DIR, 'matricula.proto');
export const REGISTRO_PACKAGE = 'registro';
export const MATRICULA_PACKAGE = 'matricula';

export const LOADER_OPTIONS: protoLoader.Options = {
  keepCase: true,
  enums: String,
  longs: String,
  defaults: true,
  arrays: true,
};

export const CORRELATION_ID_HEADER = 'x-correlation-id';
// Enviado pelo grpc-js a partir da 2ª tentativa de uma chamada (retry).
export const TENTATIVAS_ANTERIORES_HEADER = 'grpc-previous-rpc-attempts';

// Retry automático só em métodos IDEMPOTENTES: repetir não muda o resultado.
// SolicitarMatricula entra porque o request_id (Idempotency-Key) torna a repetição
// segura. ReservarVaga e LiberarVaga ficam de fora: repetir após uma resposta
// perdida poderia ocupar (ou liberar) duas vagas.
export const METODOS_COM_RETRY = {
  registro: ['ConsultarVagas', 'VerificarPreRequisitos', 'ListarTurmas', 'ConsultarAluno'],
  matricula: ['SolicitarMatricula', 'ListarMatriculas'],
} as const;

// Política nativa do gRPC: até 3 tentativas, só para UNAVAILABLE (serviço fora do
// ar ou instância reiniciando), com espera exponencial de 100 ms, 200 ms…
// Todas as tentativas cabem dentro da MESMA deadline da chamada.
function configDeRetry(servicoCompleto: string, metodos: readonly string[]): string {
  return JSON.stringify({
    methodConfig: [
      {
        name: metodos.map((method) => ({ service: servicoCompleto, method })),
        retryPolicy: {
          maxAttempts: 3,
          initialBackoff: '0.1s',
          maxBackoff: '1s',
          backoffMultiplier: 2,
          retryableStatusCodes: ['UNAVAILABLE'],
        },
      },
    ],
  });
}

export function tentativaDe(metadata: grpc.Metadata): number {
  return Number(metadata.get(TENTATIVAS_ANTERIORES_HEADER)[0] ?? 0) + 1;
}

export interface OpcoesChamada {
  deadlineMs: number;
  correlationId?: string;
}

export type Requisicao<F> = F extends (req: infer R) => unknown ? R : never;
export type Resposta<F> = F extends (...args: never[]) => Promise<infer R> ? R : never;

type MetodoUnario = (
  req: unknown,
  metadata: grpc.Metadata,
  options: grpc.CallOptions,
  callback: (err: grpc.ServiceError | null, res: unknown) => void,
) => grpc.ClientUnaryCall;

// No Cloud Run o serviço é alcançado em https://<servico>.run.app:443: o Google
// termina o TLS e repassa ao container em HTTP/2 sem TLS (h2c). No compose não há TLS.
function credenciaisPara(endereco: string): grpc.ChannelCredentials {
  return endereco.endsWith(':443') ? grpc.credentials.createSsl() : grpc.credentials.createInsecure();
}

export class ClienteGrpc<S> {
  private readonly cliente: grpc.Client;

  constructor(
    protoPath: string,
    pacote: string,
    servico: string,
    endereco: string,
    metodosComRetry: readonly string[],
  ) {
    const definicao = protoLoader.loadSync(protoPath, LOADER_OPTIONS);
    const pkg = grpc.loadPackageDefinition(definicao)[pacote] as grpc.GrpcObject;
    const Construtor = pkg[servico] as grpc.ServiceClientConstructor;
    this.cliente = new Construtor(endereco, credenciaisPara(endereco), {
      'grpc.max_reconnect_backoff_ms': 2000,
      'grpc.dns_min_time_between_resolutions_ms': 2000,
      'grpc.service_config': configDeRetry(`${pacote}.${servico}`, metodosComRetry),
      'grpc.service_config_disable_resolution': 1,
    });
  }

  chamar<M extends keyof S & string>(
    metodo: M,
    req: Requisicao<S[M]>,
    opcoes: OpcoesChamada,
  ): Promise<Resposta<S[M]>> {
    const metadata = new grpc.Metadata();
    if (opcoes.correlationId) {
      metadata.set(CORRELATION_ID_HEADER, opcoes.correlationId);
    }
    const fn = (this.cliente as unknown as Record<string, MetodoUnario>)[metodo];

    return new Promise((resolve, reject) => {
      fn.call(this.cliente, req, metadata, { deadline: Date.now() + opcoes.deadlineMs }, (err, res) => {
        if (err) {
          reject(err);
        } else {
          resolve(res as Resposta<S[M]>);
        }
      });
    });
  }

  fechar(): void {
    this.cliente.close();
  }
}

export function criarClienteRegistro(endereco: string): ClienteGrpc<RegistroAcademicoService> {
  return new ClienteGrpc(REGISTRO_PROTO, REGISTRO_PACKAGE, 'RegistroAcademicoService', endereco, METODOS_COM_RETRY.registro);
}

export function criarClienteMatricula(endereco: string): ClienteGrpc<MatriculaService> {
  return new ClienteGrpc(MATRICULA_PROTO, MATRICULA_PACKAGE, 'MatriculaService', endereco, METODOS_COM_RETRY.matricula);
}

// Erros de rede do Node também têm `code`, mas como string ('ECONNREFUSED').
export function ehErroGrpc(err: unknown): err is grpc.ServiceError {
  return typeof err === 'object' && err !== null && typeof (err as { code?: unknown }).code === 'number';
}
