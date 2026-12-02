export type Severidade = 'INFO' | 'WARNING' | 'ERROR';

export interface CamposLog {
  cid?: string;
  tentativa?: number;
  severidade?: Severidade;
}

// Com LOG_FORMAT=json (Cloud Run), cada linha vira um registro estruturado no
// Cloud Logging: `severity` define o nível e os demais campos ficam pesquisáveis,
// por exemplo jsonPayload.cid="ab12cd34" mostra a requisição nos 3 serviços.
export function criarLog(servico: string): (mensagem: string, campos?: CamposLog) => void {
  const json = process.env.LOG_FORMAT === 'json';
  return (mensagem, campos = {}) => {
    if (!json) {
      console.log(`[${servico}] ${mensagem}`);
      return;
    }
    const { severidade = 'INFO', ...resto } = campos;
    console.log(JSON.stringify({ severity: severidade, message: `[${servico}] ${mensagem}`, servico, ...resto }));
  };
}
