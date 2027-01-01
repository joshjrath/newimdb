import { z } from "zod";

/** Shared building blocks for typed actions (strict schemas; handlers run server-side only). */
export const id = z.number().int().positive();
export const star = z.number().min(0.5).max(5).multipleOf(0.5);
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const txt = (n: number) => z.string().max(n);
export const kind = z.enum(["movie", "tv", "anime", "game", "book", "manga", "comic"]);
export type Def<S extends z.ZodTypeAny> = { schema: S; run: (a: z.infer<S>) => unknown };
export const def = <S extends z.ZodTypeAny>(schema: S, run: (a: z.infer<S>) => unknown): Def<S> => ({ schema, run });
