export const config = {
  porta: Number(process.env.PORT ?? 50051),
  databaseUrl: process.env.DATABASE_URL ?? 'postgresql://academico:academico@localhost:5433/matricula_db',
  // Conexões por instância. O db-f1-micro do Cloud SQL aceita só ~25 no total.
  dbPoolMax: Number(process.env.DB_POOL_MAX ?? 5),
  registroUrl: process.env.REGISTRO_GRPC_URL ?? 'localhost:50052',
  registroDeadlineMs: Number(process.env.REGISTRO_DEADLINE_MS ?? 2000),
};
