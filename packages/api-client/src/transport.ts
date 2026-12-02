import { ApiError, type Infer } from "@issuelens/contracts";

export interface ClientOptions {
  baseUrl: string;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}
export class ApiClientError extends Error {
  readonly status: number;
  readonly conflict: Infer<typeof ApiError>["conflict"];
  readonly code: string;
  constructor(status: number, error: Infer<typeof ApiError>) {
    super(error.message);
    this.status = status;
    this.conflict = error.conflict;
    this.code = error.code;
  }
}

export function transport(options: ClientOptions, auth?: string) {
  const send = options.fetch ?? fetch;
  return async function request<T>(
    path: string,
    schema: { parse(input: unknown): T },
    body?: object,
    key?: string,
    method?: "DELETE",
  ) {
    const headers = new Headers();
    if (auth) headers.set("Authorization", "Bearer " + auth);
    if (key) headers.set("Idempotency-Key", key);
    const init: RequestInit = { headers };
    if (method) init.method = method;
    if (options.signal) init.signal = options.signal;
    if (body !== undefined) {
      headers.set("Content-Type", "application/json");
      init.method = "POST";
      init.body = JSON.stringify(body);
    }
    const response = await send(new URL("/v1/" + path, options.baseUrl), init);
    if (
      (response.status >= 500 || response.status === 429) &&
      !response.headers.get("content-type")?.includes("application/json")
    ) {
      throw new ApiClientError(response.status, {
        code: "ServiceUnavailable",
        message: "Service unavailable (HTTP " + response.status + ")",
      });
    }
    const data: unknown = await response.json();
    if (!response.ok)
      throw new ApiClientError(response.status, ApiError.parse(data));
    return schema.parse(data);
  };
}
