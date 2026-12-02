import { createPublicApiClient } from "@issuelens/api-client";
export const api = createPublicApiClient({ baseUrl: location.origin });

export function newTaskKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
