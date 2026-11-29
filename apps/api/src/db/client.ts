import {
  createPool,
  type Pool,
  type PoolConnection,
  type RowDataPacket,
  type ResultSetHeader,
} from "mysql2/promise";
import { databaseConfig } from "../config.ts";
export type DbPool = Pool;
export type DbExecutor = Pool | PoolConnection;
export function openPool() {
  const config = databaseConfig();
  return createPool({
    host: config.OB_HOST,
    port: config.OB_HOST_PORT,
    database: config.OB_DATABASE,
    user: config.OB_USER,
    password: config.OB_TENANT_PASSWORD,
    connectionLimit: 8,
    timezone: "Z",
    dateStrings: true,
  });
}
type Params = (string | number | boolean | null)[];
export async function queryRows<T>(
  db: DbExecutor,
  sql: string,
  params: Params,
  schema: { parse(value: unknown): T },
) {
  const [rows] = await db.query<RowDataPacket[]>(sql, params);
  try {
    return rows.map((row) => schema.parse(row));
  } catch (cause) {
    throw new Error("数据库行解码失败", { cause });
  }
}
export async function execAffecting(
  db: DbExecutor,
  sql: string,
  params: Params = [],
) {
  const [result] = await db.query<ResultSetHeader>(sql, params);
  return result.affectedRows;
}
export async function insertRows(
  db: DbExecutor,
  statement: string,
  rows: Params[],
  onDuplicate: string,
) {
  for (let offset = 0; offset < rows.length; offset += 100) {
    const batch = rows.slice(offset, offset + 100);
    const placeholders = batch
      .map((row) => "(" + row.map(() => "?").join(",") + ")")
      .join(",");
    await execAffecting(
      db,
      statement +
        " VALUES " +
        placeholders +
        " ON DUPLICATE KEY UPDATE " +
        onDuplicate,
      batch.flat(),
    );
  }
}
export async function withTransaction<T>(
  pool: Pool,
  fn: (tx: PoolConnection) => Promise<T>,
) {
  const tx = await pool.getConnection();
  try {
    await tx.beginTransaction();
    const result = await fn(tx);
    await tx.commit();
    return result;
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.release();
  }
}
