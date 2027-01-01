/**
 * Prefilled questions for each place the Ask box appears. Pure and client-safe (no database):
 * "this" is resolved to the page's title by the parser, so the same questions work anywhere.
 */
export type AskFrom = "home" | "title" | "queue" | "calendar" | "insights" | "together" | "palette" | "page";

export function suggestionsFor(from: AskFrom | undefined, title?: string | null): string[] {
  const t = title ? title : "this";
  switch (from) {
    case "title":
      return [`Where am I in ${t}?`, `What's similar to ${t} in my library?`, "What can I finish in 2 hours?", "What should I watch tonight?"];
    case "queue":
      return ["What can I finish in 2 hours?", "What's closest to finishing?", "Which games have I abandoned the longest?", "Build me something for a trip"];
    case "calendar":
      return ["What should I watch before the upcoming release?", "What are my priorities this month?", "What should I watch tonight?"];
    case "insights":
      return ["What were my favourite movies last year?", "What genres do I genuinely enjoy?", "How has my taste changed?", "How many films did I watch this year?"];
    case "together":
      return ["What should we watch together?", "What should I watch with my partner?", "What's closest to finishing?"];
    case "home":
    default:
      return ["What should I watch tonight?", "What's closest to finishing?", "What are my priorities this month?", "What have I watched but never rated?", "Which franchises should I revisit?", "Are my subscriptions worth it?"];
  }
}
