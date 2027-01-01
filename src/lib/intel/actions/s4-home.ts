import { z } from "zod";
import { def, day, id, star, txt, type Def } from "../../eco/actionKit";
import * as cap from "../../s4/track/capture";
import { getHomeLayout, resetHomeLayout, setHomeLayout } from "../../s4/track/homeLayout";

/** Offline replay metadata: an operation id makes a capture idempotent. */
const op = { opId: z.string().min(8).max(80).regex(/^[A-Za-z0-9_.:-]+$/).optional(), deviceId: z.string().max(80).regex(/^[A-Za-z0-9_.:-]*$/).optional(), at: z.string().max(40).optional() };

/** Sprint 04 actions for Home customisation and Quick Capture (track area). */
export const ACTIONS_S4_HOME: Record<string, Def<z.ZodTypeAny>> = {
  "home.layout": def(z.object({}).strict(), () => getHomeLayout()),
  "home.layoutSet": def(z.object({ order: z.array(txt(30)).max(30), hidden: z.array(txt(30)).max(30) }).strict(), (a) => setHomeLayout(a)),
  "home.layoutReset": def(z.object({}).strict(), () => resetHomeLayout()),
  "capture.context": def(z.object({}).strict(), () => cap.captureContext()),
  "capture.title": def(z.object({ mediaId: id }).strict(), (a) => cap.captureTitle(a.mediaId)),
  "capture.nextEpisode": def(z.object({ mediaId: id, episodeId: id.optional(), ...op }).strict(), (a) => cap.captureNextEpisode(a)),
  "capture.logMovie": def(z.object({ mediaId: id, watchedOn: day.optional(), rating: star.nullable().optional(), theater: z.boolean().optional(), ...op }).strict(), (a) => cap.captureLogMovie(a)),
  "capture.nextUnit": def(z.object({ mediaId: id, unitId: id.optional(), ...op }).strict(), (a) => cap.captureNextUnit(a)),
  "capture.session": def(z.object({ mediaId: id, op: z.enum(["start", "finish", "log"]), sessionId: id.optional(), durationMin: z.number().min(1).max(1440).optional(), listen: z.boolean().optional(), note: txt(2000).optional(), ...op }).strict(), (a) => cap.captureSession(a)),
  "capture.rate": def(z.object({ mediaId: id, rating: star.nullable(), baseRating: star.nullable().optional(), ...op }).strict(), (a) => cap.captureRate(a)),
  "capture.watchlist": def(z.object({ mediaId: id, ...op }).strict(), (a) => cap.captureWatchlist(a)),
  "capture.moment": def(z.object({ mediaId: id, title: txt(200), episodeId: id.optional(), unitId: id.optional(), description: txt(4000).optional(), timestampSec: z.number().int().min(0).max(1e6).optional(), favorite: z.boolean().optional(), ...op }).strict(), (a) => cap.captureMoment(a)),
  "capture.note": def(z.object({ mediaId: id.optional(), text: txt(20000), title: txt(200).optional(), ...op }).strict(), (a) => cap.captureNote(a)),
};
