/**
 * What's new, in plain words, newest first. Add an entry with every update you want the
 * bell to announce; its `id` must never change once shipped. The bell shows the entries
 * that arrived with each deploy.
 */
export interface ChangelogEntry {
  id: string;
  date: string; // YYYY-MM-DD
  title: string;
  items: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    id: "2026-12-31-data-safety",
    date: "2026-12-31",
    title: "Your library, safely backed up",
    items: [
      "Studio → Import & backup has a new Download full backup button: one file with your whole database, every image you uploaded, and a checksum of everything. It's the complete backup (the JSON one leaves out lists, ranking boards and arcs). Keep a copy somewhere other than this server.",
      "Data inventory, next to it, counts and fingerprints everything in your library so it can be checked before and after any big change.",
      "While the app is being rebuilt, automatic jobs that merge duplicates, fold anime films into their series, tidy away seasons and episodes, or change statuses, categories and filler marks by themselves are paused. Nothing you do yourself changes.",
    ],
  },
  {
    id: "2026-12-30-phone-revamp",
    date: "2026-12-30",
    title: "Made for your phone",
    items: [
      "Rating episodes: tap one and a sheet opens along the bottom with big rating buttons. Pick a rating and it moves straight on to the next episode, so a whole season is a row of taps. ‹ › step back and forward, Done closes it.",
      "The episode grid wraps each season onto rows (with episode numbers in the corner) instead of scrolling sideways, and the stats above it are smaller.",
      "Library: the filters fold into one Filters button that opens a sheet (it stays open while you pick several). Cards are compact, about six titles a screen; the poster wall shows three across with titles.",
      "Title pages lead with a small poster next to the title, not a screen-filling one.",
      "Studio's table turns into a tidy list, the bottom tab bar has real icons, and keyboard tips are replaced by touch tips.",
    ],
  },
  {
    id: "2026-12-29-discover-anime",
    date: "2026-12-29",
    title: "Discover: anime recommendations, rebuilt",
    items: [
      "Recommended → Anime is new. It's built from a local catalogue of AniList's few thousand most popular anime, with each show's detailed tags (how central each theme is), studio, source and fans' picks. The first build runs in the background (about five minutes) and refreshes weekly.",
      "Your taste is learned from every anime you've rated (a season's episode ratings count for that season) and every show you dropped: for each theme, how far above or below your own average you rate shows that have it.",
      "Rows: Top picks for you, Continue the story (the next part of series you finished), Because you loved… (for your top favourites), More of the themes you rate highest, Hidden gems, and Airing now. Sequels only appear once you've seen what comes before.",
      "Every anime has its own page: your match, the rating you'd likely give it, why it fits you (or doesn't), its themes, the rest of its series, and More like this. Your own anime pages link to it.",
      "Browse all anime: search the whole catalogue and filter by genre, theme, format and year, ordered by fit, score, popularity or newest.",
      "+ Plan adds a show to your list (a next part goes into its series); ✕ means not for me, with undo. Movies & TV recommendations are unchanged, one tab over.",
    ],
  },
  {
    id: "2026-12-29-catch-me-up",
    date: "2026-12-29",
    title: "Catch me up",
    items: [
      "Shows and anime you've started have a Catch me up button (it says 'Been a while?' once it's been two months). It recaps everything up to the last episode you watched, and nothing after it.",
      "Recap videos from YouTube, picked for where you stopped: the part-season you're in, the last season you finished, and everything before it. Only videos uploaded before your next episode first aired are shown, so they can't contain it; titles that name a later season are dropped too. If we don't know when your next episode aired, it shows no videos rather than risk it.",
      "The story so far: the summary of every episode you've watched, season by season, with your ratings and favourites. The season you stopped in is open.",
      "Recap videos need a free YouTube Data API key added as YOUTUBE_API_KEY in the site's Railway settings; the story works without it.",
    ],
  },
  {
    id: "2026-12-29-saved-filters",
    date: "2026-12-29",
    title: "Your filters stay put",
    items: [
      "Movies, TV Shows, Anime and All Media each remember their filters and sort: leave and come back (from the sidebar, the tab bar or a fresh visit) and they're as you left them.",
      "Search text isn't kept. Taking every filter off, or Clear filters, is remembered too.",
      "The release calendar now also keeps its genre, hype, 'only mine' and 'everything' filters.",
    ],
  },
  {
    id: "2026-12-28-phone",
    date: "2026-12-28",
    title: "Made for your phone",
    items: [
      "On a phone the sidebar folds into a slim top bar with the bell and a menu button; the menu opens everything else (search, lists, statistics, studio) as a sheet.",
      "A tab bar at the bottom takes you to Movies, TV, Anime, Recommended and Rankings in one tap.",
      "Drag and drop works by touch: hold a movie, poster or list item for a moment, then drag it. Rankings, tier lists and lists all use it.",
      "Nothing is wider than the screen any more (Rankings by release year and Statistics used to spill sideways), detail pages lead with the title rather than a full-screen poster, and toasts and save bars sit above the tab bar.",
    ],
  },
  {
    id: "2026-12-28-motion",
    date: "2026-12-28",
    title: "A little motion",
    items: [
      "Pages settle in softly when you open them, and buttons, chips and tabs give a little when you press them.",
      "The season calendar, anime details, the updates bell and list sharing open with a quick fade and grow; toasts rise in from the bottom and slide back down when they go.",
      "Rankings and season cards arrive in a short cascade, progress bars fill in, and when you reorder a ranking the movies glide to their new places.",
      "Rating episodes stays instant: nothing animates on keyboard work. If your device asks for reduced motion, all of this is off.",
    ],
  },
  {
    id: "2026-12-27-drag-fill-ratings",
    date: "2026-12-27",
    title: "Drag a rating across episodes",
    items: [
      "In the episode grid, press on an episode you've rated and drag across others: they all get the same rating, like a spreadsheet's fill handle. On a phone, hold the episode for a moment, then drag.",
      "It fills the run of episodes between where you started and where you let go (episodes not out yet are skipped), and an Undo button puts the old ratings back.",
      "A plain click still opens the episode as before.",
    ],
  },
  {
    id: "2026-12-27-release-rankings",
    date: "2026-12-27",
    title: "Rankings by release year (and month)",
    items: [
      "New in Rankings: 📅 By release year. The movies that came out in a year, ranked automatically by your rating. A movie counts for the year it was released, so The Batman watched in 2026 stays in 2022.",
      "Pick a month to see that month's ranking. Movies you've seen but not rated wait underneath until you rate them.",
      "Movies tied on a rating get ▲▼ so you can put them in your order. Your order is kept, but a new rating still moves a movie.",
      "Two looks: a numbered list, or a Letterboxd-style poster grid with stars.",
      "Cinema or streaming: rank just the movies you saw in cinemas, or just the ones you streamed, using what you marked for each movie.",
      "Drag and drop movies tied on a rating into your order, in the list or the poster grid (▲▼ still work, for phones).",
      "Star filter: tap ★★★★★ (or any rating you've given) to see just those movies, still numbered by where they rank overall.",
    ],
  },
  {
    id: "2026-12-27-up-next",
    date: "2026-12-27",
    title: "Library: one compact Up next panel",
    items: [
      "Currently watching, Currently airing, New seasons and Upcoming are now tabs in one small panel above your library, with smaller cards, instead of four big strips.",
      "New seasons only lists seasons that are actually out. Announced seasons and premieres moved to 'Coming soon', a short dated list that opens the show.",
      "Hide folds the panel away. Your tab and whether it's hidden are remembered.",
    ],
  },
  {
    id: "2026-12-27-season-calendar",
    date: "2026-12-27",
    title: "Anime Seasons: a season calendar, and several seasons at once",
    items: [
      "The ▦ button next to the season arrows opens a calendar of every season back to 1990. Scroll, or jump by decade.",
      "Tap seasons to pick several (up to 8), or tap a year to pick all four, then 'Show N seasons'. Every show appears once, tagged with its season, and all the filters and sorting work across them. Double-tap a season to jump straight to it.",
      "Remove a season with its × chip; 'Back to this season' returns to one season. Your picks are remembered.",
    ],
  },
  {
    id: "2026-12-27-seasons-matching",
    date: "2026-12-27",
    title: "Anime Seasons: spin-offs and shows added from elsewhere",
    items: [
      "Spin-offs are their own shows now: My Hero Academia: Vigilantes no longer counts as a season of My Hero Academia (and no longer borrows its IMDb score). Cards say 'Spin-off of …' instead.",
      "Shows you added from TMDB or TVmaze (no MyAnimeList id) are recognised by name, so they show as watching or seen instead of new (Sentenced to Be a Hero).",
      "Adding a show you already have uses your entry instead of making a second one, and anime added twice under a short and a full title are merged automatically (your original entry, with its progress, is kept).",
    ],
  },
  {
    id: "2026-12-27-imdb-slider",
    date: "2026-12-27",
    title: "An IMDb slider everywhere, and clearer season arrows",
    items: [
      "The slider stays put while you drag it: nothing appears or disappears around it, and the Library's Airing / Currently watching strips stay while only the IMDb slider is set.",
      "Every IMDb filter is now a slider: Library, Recommended, anime Seasons and the release calendar. Slide to 7.5 and anything IMDb rates lower disappears. All the way left means any rating.",
      "On Seasons and the release calendar, new titles often have no IMDb score yet. They stay unless you untick 'Keep … IMDb hasn't scored'. Films on your watchlist always stay.",
      "Sorting by IMDb rating: when two titles have the same score, the one more people rated comes first (Library, lists, Recommended and Seasons).",
      "Seasons: the season you're viewing is always the middle tab, the arrows move one season at a time, each tab says how far it is from now ('2 seasons ago', 'Next season'), and 'Back to this season' brings you home.",
    ],
  },
  {
    id: "2026-12-27-seasons-progress",
    date: "2026-12-27",
    title: "Anime Seasons: IMDb progress bar, and hide sequels",
    items: [
      "While IMDb scores are being found for a season, a progress bar shows how far along it is (percentage and current step). Scores appear as soon as it finishes.",
      "New 'Hide sequels' button: hides later seasons of shows you haven't watched, so the list is just new shows. Sequels of your own shows always stay under Your shows. It's remembered with your other filters.",
    ],
  },
  {
    id: "2026-12-27-seasons-imdb",
    date: "2026-12-27",
    title: "Anime Seasons: IMDb scores, and your filters remembered",
    items: [
      "Every show in Seasons now leads with its IMDb score (click it to open IMDb), and you can sort by IMDb score.",
      "IMDb lists most anime once for the whole show, so a later season shows the series score, marked 'series'. Shows in your library use their own IMDb entry; the rest are matched on IMDb by title. The first time you open a season this takes a moment, then it's cached.",
      "Seasons remembers your filters (format, genre, search and sort) and which season you were on, counted from now, so 'next season' stays next season.",
    ],
  },
  {
    id: "2026-12-27-with-or-alone",
    date: "2026-12-27",
    title: "With Kayla or on your own, and a clearer Seasons page",
    items: [
      "Shows you watch with someone now have a 'Usually watched' switch: with them, or on your own. Mark the exceptions either way (press O, click an episode, or select a run). Switching the default never changes episodes you've marked.",
      "Episodes saved for the other person get a pink WITH badge, and ones you can watch alone get a blue OK badge. You get a 'Next' pointer and a filter for each side.",
      "Anime Seasons: full titles (with the Japanese title underneath) instead of cut-off names, a clear 'Sequel · Season 3' tag with what it follows, and roomier cards.",
      "No more add button for sequels the automatic episode check will bring in anyway. You'll see 'Added automatically when it airs' instead. Seasons already in your series are recognised, so nothing gets added twice. '+ Add sequel' is only offered for shows that don't update themselves.",
    ],
  },
  {
    id: "2026-12-27-solo-episodes",
    date: "2026-12-27",
    title: "Episodes you can watch on your own",
    items: [
      "On a show you watch with someone, you can mark episodes that are okay to watch without them. Click an episode and tick 'Okay to watch without Kayla', press O, or select a run of episodes and use the button.",
      "Those episodes get a small blue OK badge. 'Next without Kayla' jumps to the next one you haven't seen, and the 'Without Kayla' filter shows only those.",
      "None of this appears on shows you watch alone. The marks are kept in backups.",
    ],
  },
  {
    id: "2026-12-27-anime-seasons",
    date: "2026-12-27",
    title: "Anime: browse by season",
    items: [
      "New Seasons view in Anime: last season, this season and next season (and any other with the arrows), from AniList's seasonal chart.",
      "Every show carries its MyAnimeList score (the same one your anime list shows) and its AniList score. Sort by popularity, either score or start date, and filter by format, genre or studio.",
      "It knows your list cour by cour. Shows you're watching say so with a Continue button. A new cour of something you've seen is marked 'New cour', not suggested as a new show, and one click adds it to that series as its next season. New shows are one click from Plan to watch.",
      "Cours of shows you dropped are tucked into their own section, hidden until you open it (your choice is remembered).",
      "Release calendar: in My watchlist, 'Out now, not seen yet' now comes before 'Coming up'.",
    ],
  },
  {
    id: "2026-12-23-release-line",
    date: "2026-12-23",
    title: "Release calendar: a left-to-right timeline",
    items: [
      "Releases now run along a line, left to right: one circle per release day, showing that day's most hyped poster. Bigger, hotter-coloured circles mean more hype, and a number shows how many films open that day.",
      "Click a circle to see that day's films underneath. Use the arrows (or scroll sideways) to move along, and the bars at the top to jump ahead.",
      "The old week-by-week grid is still there under ▦ Grid, and your choice is remembered.",
    ],
  },
  {
    id: "2026-12-23-hype",
    date: "2026-12-23",
    title: "Hype scores on the release calendar",
    items: [
      "Every upcoming release has a 🔥 hype score from 0 to 10: how much attention it's getting on TMDB (page views, watchlist and favourite adds), plus a boost from IMDb votes once a film has them.",
      "Most anticipated: the 10 most hyped films in your chosen range, in a row above the timeline.",
      "Filter by hype (5+, 7+ or events only). Within each day, the most hyped films come first.",
      "Open a film to see where its score comes from, with links to IMDb and TMDB.",
      "The calendar now shows cinema releases by default.",
    ],
  },
  {
    id: "2026-12-22-release-calendar",
    date: "2026-12-22",
    title: "Release calendar, and a new Statistics page",
    items: [
      "Release calendar (in the rail): every movie coming to cinemas and digital over the next week, month, 3 months, 6 months or year, grouped by week and day, for your region.",
      "A strip across the top shows how busy each week is; click it to jump there. Filter by genre, cinema or digital, search, or show only your watchlist.",
      "Click any release to add it to your watchlist: where you'll see it (cinema or at home), who with, how much you want it, a note, and any of your lists.",
      "My watchlist: countdowns to what's coming, what's out that you haven't seen yet, what you saw (and how many days after release), and what you skipped.",
      "Statistics is redesigned: a bigger overview, sections you can jump between, hours per month split by movies, TV and anime, ratings in score colours, and your highest rated as a poster row.",
      "At the cinema is now a film strip: your trips stacked by month, cinema rewatches marked, a Today line, and your planned trips waiting after it, with how many of your wanted movies you actually saw.",
    ],
  },
  {
    id: "2026-12-21-rewatches",
    date: "2026-12-21",
    title: "Rewatches",
    items: [
      "Log a rewatch on any film's page (+ Log a rewatch): the date, an optional rating and note for that watch, and theater or streaming.",
      "A film stays one entry: no duplicate cards, and your movie count doesn't go up. Cards show ↻ with how many times you've rewatched.",
      "Movies → Rewatches: every rewatch as a month-by-month diary, plus your most rewatched films.",
      "Sort by Most rewatched. A rewatch's rating only becomes your rating if you tick the box.",
      "Letterboxd imports log diary rewatches as rewatches on the same entry, and only once.",
      "Statistics shows your rewatches next to Movies, which still counts each film once. Rewatches are included in backups.",
    ],
  },
  {
    id: "2026-11-20-share-studio",
    date: "2026-11-20",
    title: "Share: a whole new image studio",
    items: [
      "\"Make Instagram image\" is now Share, a full studio with a big live preview. The old specular.blog footer is gone, and the footer is empty unless you add one.",
      "Any size: one-tap presets for Instagram (post, square, story), X, Discord, YouTube, TikTok, Threads, Bluesky, Facebook, Pinterest, Reddit and wallpapers, or type your own width and height.",
      "Five layouts (Classic, Poster hero, Cinematic, Big score, Minimal) that rearrange to fit any shape.",
      "Backgrounds from the poster, blurred artwork, 12 palettes, your own gradient or solid colour, or your own image (it stays on your device). Darken, blur, grain and vignette controls.",
      "Four fonts, text size, text and accent colours, alignment, margins, poster corners, shadow and outline.",
      "Choose what shows: poster, heading, title, year, genres, stars, score, rating words, status, IMDb, where/when watched, who with, review, spoiler tag.",
      "Long reviews: shrink to fit, an excerpt, or a carousel of slides. Export as PNG or JPEG at 1× or 2×, copy to the clipboard, or share straight from your phone. Your style is remembered.",
    ],
  },
  {
    id: "2026-11-19-tiers-d",
    date: "2026-11-19",
    title: "Tier lists: a D tier and bigger posters",
    items: [
      "A D tier (Meh), between C and F. Auto-sort puts 2–2.5★ there.",
      "A poster-size slider on tier lists. From medium size up, titles show under the posters. Your size is remembered.",
      "Only shows you've finished or dropped can be ranked. If a new season puts a ranked show back to Watching, it's hidden but keeps its spot until you're done.",
    ],
  },
  {
    id: "2026-11-19-custom-rankings",
    date: "2026-11-19",
    title: "Rankings of your own, and Lists your way",
    items: [
      "Make your own rankings: + New ranking on the Rankings page. Rank one of your lists, a genre, just Movies/TV/Anime, or start empty and add any title.",
      "Nothing gets auto-ranked: titles wait in the tray and you place only the ones you want. Each ranking has both a top list and a tier list.",
      "Lists have the same layouts as the library (Cards, Poster wall, Big posters, List), and ⇅ Reorder lets you put your lists in your own order.",
      "List covers always show all four posters, never cut off at the edge.",
    ],
  },
  {
    id: "2026-11-19-rankings",
    date: "2026-11-19",
    title: "Rankings: your top list and your tier list",
    items: [
      "Rankings (in the side bar): your #1, #2, #3… for Movies, TV and Anime, with a podium for the top three. Drag to reorder, or start from your ratings.",
      "A tier list (S, A, B, C, F in the classic colours): drag posters between tiers, or tap one then tap a tier. Auto-sort by your ratings to start.",
      "Lists, Statistics and Rankings have their own coloured diamonds in the side bar.",
      "Library layouts: Cards, Poster wall, Big posters or List, switched above any library page and remembered on each device.",
    ],
  },
  {
    id: "2026-11-06-stats-deeper",
    date: "2026-11-06",
    title: "A much deeper Statistics page",
    items: [
      "Your year of watching as a day-by-day calendar, with your current and longest streaks.",
      "Longest runs of back-to-back 5/5 episodes, your best seasons and biggest binge days.",
      "You vs IMDb: whether you rate higher or lower, and the titles you disagree with IMDb about most.",
      "Where your time goes (movies, TV, anime), your watching days of the week, and the decades you watch.",
      "Star an episode as one of your favourites (★ in the rating popup, or press *): it gets a gold star in the grid and shows in Statistics.",
      "Sort by episode count (most or fewest) in the library, Studio, lists and Recommended.",
    ],
  },
  {
    id: "2026-11-06-imdb-sort-colours",
    date: "2026-11-06",
    title: "Sort by IMDb rating, colourful progress",
    items: [
      "Sort by IMDb rating (highest or lowest), in the library and in lists. Your own is now called \"My rating\" so the two don't get mixed up.",
      "Progress bars change colour as you go: coral 0–24%, orange 25–49%, yellow 50–74%, blue 75–99%, and green only at 100%.",
      "Tapping filters no longer jumps you to the top of the page.",
      "Recommended has tools: sort by best match, IMDb rating or year (reversible), filter by streaming service, genre, Anime / TV / Movies, and a minimum IMDb rating like 7.5.",
      "Library pages have a minimum IMDb rating filter too, which combines with every other filter.",
      "All Media: every movie, show and anime in one place, with the same rows and filters, and Movies / TV / Anime toggles.",
    ],
  },
  {
    id: "2026-11-06-alone",
    date: "2026-11-06",
    title: "\"Alone\" in Watched with",
    items: [
      "Anything you've watched with nobody marked counts as Alone: filter by it in the library and Studio, and see it in Statistics next to the people you watch with.",
      "Every title shows its IMDb rating under yours, on library cards and its page, refreshed from IMDb every few days.",
      "Status chips can be combined: tap Currently watching and Dropped to see both.",
    ],
  },
  {
    id: "2026-11-04-share-lists",
    date: "2026-11-04",
    title: "Share a list by link",
    items: [
      "Any list can be shared by link (Share on the list): friends see a poster page with what's on it and how far you've got, with a preview card when the link is pasted in a chat.",
      "Off until you turn it on, your ratings only if you choose, never your reviews or the rest of your library. Stop sharing and the link stops working.",
      "Lists sort by release date to the day, so Supergirl comes before Lanterns.",
      "Lists have the new sort menu with reverse, and an Unwatched filter.",
    ],
  },
  {
    id: "2026-11-04-picks-with-people-and-airing-fixes",
    date: "2026-11-04",
    title: "Picks for watching together, and smarter \"out\" and \"airing\"",
    items: [
      "Recommended has a row for each person you watch with (like \"Watch with Kayla\"), learned only from what you've seen together and how you rated it.",
      "Episodes IMDb lists with only this year count as out once they have real titles (Monster season 4); numbered placeholders still don't.",
      "Currently airing needs a recent episode or a dated next one, so finished shows like Gravity Falls leave it; undated leftovers after old finales are removed.",
      "A season that came out over a year ago isn't shown as \"new\" (The Legend of Korra).",
      "Each show's page has \"Check for new episodes\" to update its air dates right away.",
      "Lists can hold anything: search finds titles you haven't added too, and adds them to your library as Plan to watch.",
    ],
  },
  {
    id: "2026-11-04-live-search-theater",
    date: "2026-11-04",
    title: "Search as you type, theater timeline fixed",
    items: [
      "Search filters as you type, no Enter needed. The search in the side bar shows matching titles straight away.",
      "Every movie marked Theater now shows on the theater timeline (without a watch date, the day you rated or logged it is used).",
      "A show at 100% always goes to Completed, even if you'd set another status.",
      "Confetti when you finish a show 🎉",
    ],
  },
  {
    id: "2026-11-04-sort-both-ways",
    date: "2026-11-04",
    title: "Sort both ways, and more quick filters",
    items: [
      "A new sort menu with an ↑↓ arrow to reverse any sort: Recently ↔ Oldest watched, Highest ↔ Lowest rated, A→Z ↔ Z→A and more.",
      "Watched with: tap several people to see only what you watched with all of them.",
      "Select mode on Movies has Theater and Streaming buttons.",
      "One-time tidy-up: shows you started but haven't touched in 6 months are set to Dropped (watch an episode to bring one back).",
      "A show you finished that has a new season you haven't started stays in Currently watching: it never drifts to On hold or Dropped, and any the tidy-up dropped are back.",
      "Episode grids have an Unwatched filter and Hide filler.",
    ],
  },
  {
    id: "2026-11-04-anime-filler-progress",
    date: "2026-11-04",
    title: "Anime filler doesn't count against you",
    items: [
      "For anime, filler you haven't watched is left out of % watched, so finishing every canon episode is 100% (and Completed).",
      "Up next skips filler, and time left on a show doesn't include it. Filler you did watch still counts.",
      "When a show you've completed gets a new episode or season, it moves back to Currently watching by itself.",
    ],
  },
  {
    id: "2026-11-04-smarter-picks-views-filler",
    date: "2026-11-04",
    title: "Smarter picks, anime views, filler, and select many",
    items: [
      "Recommended learns from every rating you've given (genres, keywords, studios, decades), needs two or more of your favourites behind each pick, and shows its IMDb rating.",
      "Anime pages can group episodes by story order, release order, seasons, cours, your own arcs, or one long run.",
      "Filler episodes are marked automatically from animefillerlist.com.",
      "Tap Select on any library page to pick many titles and add who you watched with, a tag, a genre, a status or a list in one go.",
      "Placeholder seasons IMDb lists before they exist (like Spider-Man's Season 2–4) are removed.",
    ],
  },
  {
    id: "2026-11-04-stats-recs-lists",
    date: "2026-11-04",
    title: "Recommended, Lists, Statistics, and fairer automatic status",
    items: [
      "Recommended: picks for Anime, TV and Movies from your ratings and favourite genres, with where to watch them (Netflix, Hulu, Apple TV+…). Add to Plan to watch in one tap.",
      "Lists: make your own (an MCU list, comfort shows…), mixing movies, shows and anime, in your own order or by release, with a progress bar.",
      "Statistics: time watched, watched per month, who you watch with, ratings, top genres, your theater trips on a timeline, and time left on shows you've started.",
      "Automatic status no longer counts episodes that aren't out (or undated placeholders) against you, and the 30/90-day clock starts today for every show.",
      "Movies: mark where you watched them (theater or streaming).",
    ],
  },
  {
    id: "2026-11-04-episode-fixes-airing-grouping",
    date: "2026-11-04",
    title: "Fixed episode counts, Currently airing, and grouped anime",
    items: [
      "Shows the new-episode check had inflated (like Bleach at ~700 episodes) are put back to IMDb's seasons. The check can no longer add episodes that don't line up.",
      "New seasons only count episodes with a real air date as out.",
      "TV Shows and Anime have Currently airing (until the finale, back for the next premiere) and Upcoming rows.",
      "Anime films, OVAs and extra seasons are grouped into their series (JJK 0 and Season 2 inside Jujutsu Kaisen); Naruto Shippuden and Bleach: TYBW stay separate.",
      "Marvel, DC, Star Wars, Pixar, Ghibli and A24 genre filters match by title, studio and franchise. Filters you'd already added are upgraded.",
    ],
  },
  {
    id: "2026-11-04-new-seasons",
    date: "2026-11-04",
    title: "New seasons of shows you finished",
    items: [
      "TV Shows and Anime open with a \"New seasons\" row: shows you'd finished that are back, with how many new episodes are out, or when an announced season starts.",
      "Their cards get a \"New\" or \"Soon\" badge that jumps straight to the new season. Set a show to Dropped to hide it.",
      "An announced episode IMDb only lists by this year (like the next Tires premiere) no longer counts against your progress.",
    ],
  },
  {
    id: "2026-11-04-anime-sorting-and-no-duplicates",
    date: "2026-11-04",
    title: "Anime in the right place, and no more duplicates",
    items: [
      "Anime filed under TV Shows or Movies (like Bleach) moves to Anime by itself, checked against TVmaze, AniList and TMDB.",
      "Move any title between Movies, TV Shows and Anime from Studio's \"Move to\" menu; your choice is never changed again.",
      "Duplicates are merged automatically after every import and in the background, matching English or original titles and years one apart. Letterboxd's review always wins.",
    ],
  },
  {
    id: "2026-11-04-posters-automatic",
    date: "2026-11-04",
    title: "Posters fill in by themselves",
    items: [
      "Any show, anime or movie missing a poster now gets one in the background, with no button to press.",
      "The new-episode check also picks up a show's poster.",
    ],
  },
  {
    id: "2026-11-04-genres-and-new-episodes",
    date: "2026-11-04",
    title: "Genre filters, new episodes and faster rating",
    items: [
      "Add the genres you care about (True Crime, Superhero, Action…) in Settings; every title that fits is tagged straight away, and new ones as they arrive.",
      "Filter any library page by genre, and add or remove a genre on a title from its Studio page.",
      "Shows and anime check for new episodes by themselves, so there's no need to re-import.",
      "Episodes that aren't out yet show as TBA and don't count against your progress.",
      "Rate episodes from the keyboard: select a cell and type a number, use arrows to move, shift-click to select a range, and edit seasons right on the title's page.",
    ],
  },
  {
    id: "2026-11-04-posters-and-duplicates",
    date: "2026-11-04",
    title: "Posters, and one review per title",
    items: [
      "Titles imported from IMDb get their posters filled in automatically.",
      "A film from both Letterboxd and IMDb is only kept once, with Letterboxd's rating and review.",
      "Import & backup can merge any duplicates already in your library.",
      "Library pages end on a full row, with no empty slot.",
    ],
  },
  {
    id: "2026-11-04-watched-with",
    date: "2026-11-04",
    title: "Who you watched with",
    items: [
      "Add the people you watch with in Settings.",
      "On any title, pick everyone who watched it with you: nobody, one person or several.",
      "Filter your library by who you watched with, and add or remove people on many titles at once in Studio.",
    ],
  },
  {
    id: "2026-11-04-update-bell",
    date: "2026-11-04",
    title: "Update notices and safer updates",
    items: [
      "This bell tells you when an update has finished and what changed.",
      "Every update makes a backup of your library first.",
      "A warning appears if your data isn't on permanent storage.",
    ],
  },
  {
    id: "2026-11-04-easier-sign-in",
    date: "2026-11-04",
    title: "Easier sign-in on Railway",
    items: ["Set your password straight in Railway's variables.", "The sign-in page says what's wrong if it can't sign you in."],
  },
  {
    id: "2026-11-04-imdb-import",
    date: "2026-11-04",
    title: "Import from IMDb",
    items: [
      "Bring in every rating from IMDb's ratings export in one go.",
      "Same-named titles stay apart, and episode ratings land in the right season.",
    ],
  },
  {
    id: "2026-11-03-specular-design",
    date: "2026-11-03",
    title: "New look",
    items: ["Specular's design, with a colour for each of Movies, TV Shows and Anime."],
  },
];
