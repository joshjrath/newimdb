import { getDb, type DB } from "../../db";
import type { Dna } from "../contracts";

/** Entertainment DNA (taste area). STUB. */
export function tasteProfile(_db: DB = getDb()): Dna {
  return { state: "insufficient", basis: "", facets: [], averageRating: null };
}
