import { blankHit, type CatalogHit } from "./core";

/**
 * Sample catalogue entries, all FICTIONAL, for tests, screenshots and offline demos. They are
 * only used with CATALOG_FIXTURES=1 and always labelled "Sample data (not live)".
 */
export const FIXTURES: Omit<CatalogHit, "origin">[] = [
  blankHit({ provider: "igdb", providerId: "fx-g1", kind: "game", title: "Ember Tide", year: 2024, platforms: ["PC", "PS5"], genres: ["Action RPG"], creators: [{ name: "Northlight-ish Studio", role: "developer" }], overview: "A fictional sample game." }),
  blankHit({ provider: "igdb", providerId: "fx-g2", kind: "game", title: "Signal Garden", year: 2022, platforms: ["Switch"], genres: ["Puzzle"], creators: [{ name: "Tiny Orchard", role: "developer" }], overview: "A fictional sample game." }),
  blankHit({ provider: "openlibrary", providerId: "fx-b1", kind: "book", title: "The Salt Cartographer", year: 2018, pageCount: 412, creators: [{ name: "R. Example", role: "author" }], overview: "A fictional sample novel." }),
  blankHit({ provider: "openlibrary", providerId: "fx-b2", kind: "book", title: "Quiet Engines", year: 2021, pageCount: 288, creators: [{ name: "M. Placeholder", role: "author" }], overview: "A fictional sample novel." }),
  blankHit({ provider: "anilist", providerId: "fx-m1", kind: "manga", title: "Blue Lantern Alley", year: 2016, totalChapters: 142, totalVolumes: 15, publicationStatus: "finished", creators: [{ name: "K. Sample", role: "author" }], overview: "A fictional sample manga." }),
  blankHit({ provider: "anilist", providerId: "fx-m2", kind: "manga", title: "Kite Runners of Oda", year: 2020, publicationStatus: "ongoing", creators: [{ name: "T. Demo", role: "author" }], overview: "A fictional sample manga." }),
  blankHit({ provider: "comicvine", providerId: "fx-c1", kind: "comic", title: "Nightjar", year: 2014, subtitle: "48 issues", creators: [{ name: "Example Comics", role: "publisher" }], overview: "A fictional sample series." }),
  blankHit({ provider: "comicvine", providerId: "fx-c2", kind: "comic", title: "Nightjar (2019)", year: 2019, subtitle: "12 issues", creators: [{ name: "Example Comics", role: "publisher" }], overview: "A fictional relaunch, a separate continuity." }),
];
