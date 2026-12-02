export const config = {
  porta: Number(process.env.PORT ?? 50052),
  databaseUrl: process.env.DATABASE_URL ?? 'postgresql://academico:academico@localhost:5432/registro_db',
  // off | transitoria | total (ver falha-simulada.interceptor.ts)
  falhaSimulada: process.env.FALHA_SIMULADA ?? 'off',
  // Conexões por instância. O db-f1-micro do Cloud SQL aceita só ~25 no total.
  dbPoolMax: Number(process.env.DB_POOL_MAX ?? 5),
};
