import { z } from "zod";
import { def, id, txt, type Def } from "../../eco/actionKit";
import * as j from "../../s5/journal/entries";
import { JOURNAL_LINK_SUBJECTS, extraLinkTargets } from "../../s5/journal/links";
import { parseJournal } from "../../s5/journal/markup";
import { dismissJournalPrompt, journalPrompts } from "../../s5/journal/prompts";
import * as pr from "../../s5/profile/profile";
import { profileCandidates } from "../../s5/profile/candidates";
import { publicProfileProjection } from "../../s5/profile/projection";

/**
 * Sprint 05 actions: journal area (Entertainment Journal and Entertainment Profile). Owner-only,
 * like every /api/eco action. The public profile pages never call these: they render the
 * projection on the server (src/lib/s5/profile/projection.ts).
 */
const stamp = txt(40).optional();
const link = z.object({ subject: z.enum(JOURNAL_LINK_SUBJECTS), id }).strict();
const journalFields = {
  title: txt(200),
  body: txt(100_000),
  datePrecision: z.enum(j.JOURNAL_DATE_PRECISIONS),
  entryDate: txt(10).nullable(),
  moods: z.array(txt(40)).max(12),
  favourite: z.boolean(),
  links: z.array(link).max(j.MAX_LINKS),
  promptKey: txt(120).nullable(),
};
const section = z.enum(pr.PROFILE_SECTIONS);

export const ACTIONS_S5_JOURNAL: Record<string, Def<z.ZodTypeAny>> = {
  // ---- journal
  "journal.create": def(z.object(journalFields).partial().strict(), (a) => j.createJournalEntry(a)),
  "journal.update": def(z.object({ id, expectUpdatedAt: stamp, ...journalFields }).partial().required({ id: true }).strict(), (a) => j.updateJournalEntry(a)),
  "journal.get": def(z.object({ id }).strict(), (a) => j.getJournalEntry(a.id)),
  "journal.list": def(
    z.object({
      q: txt(200), mood: txt(40), favourite: z.boolean(), shared: z.boolean(), year: z.string().regex(/^\d{4}$/), precision: z.enum(j.JOURNAL_DATE_PRECISIONS),
      subject: link, mediaId: id, sort: z.enum(["date", "recent"]), limit: z.number().int().min(1).max(200), offset: z.number().int().min(0),
    }).partial().strict(),
    (a) => j.listJournalEntries(a),
  ),
  "journal.favourite": def(z.object({ id, favourite: z.boolean() }).strict(), (a) => j.setJournalFavourite(a.id, a.favourite)),
  "journal.delete": def(z.object({ id }).strict(), (a) => j.deleteJournalEntry(a.id)),
  "journal.revisions": def(z.object({ id }).strict(), (a) => j.listJournalRevisions(a.id)),
  "journal.revision": def(z.object({ id }).strict(), (a) => j.getJournalRevision(a.id)),
  "journal.restoreRevision": def(z.object({ id, expectUpdatedAt: stamp }).strict(), (a) => j.restoreJournalRevision(a.id, a.expectUpdatedAt)),
  "journal.attach": def(z.object({ entryId: id, url: txt(200), caption: txt(300).optional() }).strict(), (a) => j.addJournalAttachment(a.entryId, a.url, a.caption)),
  "journal.detach": def(z.object({ id }).strict(), (a) => j.removeJournalAttachment(a.id)),
  "journal.share": def(z.object({ id, excerpt: txt(2000), confirm: z.boolean().optional() }).strict(), (a) => j.approveJournalExcerpt(a.id, a.excerpt, a.confirm === true)),
  "journal.unshare": def(z.object({ id }).strict(), (a) => j.withdrawJournalExcerpt(a.id)),
  "journal.preview": def(z.object({ body: txt(100_000) }).strict(), (a) => parseJournal(a.body)),
  "journal.export": def(z.object({ format: z.enum(["json", "markdown"]) }).strict(), (a) => (a.format === "json" ? j.exportJournal() : { markdown: j.exportJournalMarkdown() })),
  "journal.prompts": def(z.object({}).strict(), () => journalPrompts()),
  "journal.dismissPrompt": def(z.object({ key: txt(120) }).strict(), (a) => dismissJournalPrompt(a.key)),
  "journal.linkTargets": def(z.object({}).strict(), () => extraLinkTargets()),

  // ---- profile (owner editor)
  "profile.get": def(z.object({}).strict(), () => ({ profile: pr.getOwnerProfile(), links: pr.listProfileLinks(), candidates: profileCandidates(), preview: publicProfileProjection("/profile") })),
  "profile.update": def(
    z.object({
      displayName: txt(80), bio: txt(1000), avatarUrl: txt(200).nullable(), bannerUrl: txt(200).nullable(), accent: txt(20),
      sections: z.array(z.object({ key: section, visible: z.boolean() }).strict()).max(pr.PROFILE_SECTIONS.length),
      visibility: z.enum(["private", "unlisted", "public"]), allowIndex: z.boolean(), confirm: z.boolean(),
    }).partial().strict(),
    (a) => pr.updateProfile(a),
  ),
  "profile.items": def(z.object({ section, ids: z.array(id).max(pr.MAX_ITEMS_PER_SECTION) }).strict(), (a) => pr.setProfileItems(a.section, a.ids)),
  "profile.preview": def(z.object({}).strict(), () => publicProfileProjection("/profile")),
  "profile.link.create": def(z.object({ label: txt(80) }).strict(), (a) => pr.createProfileLink(a.label)),
  "profile.link.revoke": def(z.object({ id }).strict(), (a) => pr.revokeProfileLink(a.id)),
  "profile.links": def(z.object({}).strict(), () => pr.listProfileLinks()),
};
