"use client";
import { api } from "./api";

/** Call an ecosystem action (src/lib/eco/actions.ts). Resolves only on a confirmed save. */
export async function eco<T = unknown>(action: string, args: unknown): Promise<T> {
  const r = await api<{ result: T }>("/api/eco", { body: { action, args } });
  return r.result;
}
