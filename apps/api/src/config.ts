import { z } from "zod";
const database = z.object({
  OB_HOST: z.string().default("127.0.0.1"),
  OB_HOST_PORT: z.coerce.number().int().positive().default(2881),
  OB_DATABASE: z.string().default("issuelens"),
  OB_USER: z.string().default("root@test"),
  OB_TENANT_PASSWORD: z.string().min(1),
});
export const databaseConfig = () => database.parse(process.env);
export const apiConfig = () =>
  database
    .extend({
      WORKER_API_TOKEN: z.string().min(16),
      PORT: z.coerce.number().int().positive().default(3000),
    })
    .parse(process.env);
