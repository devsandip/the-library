# Stories first

The unit on screen becomes the story, not the newsletter: a front page of stories picked out of every newsletter, with the newsletter as the byline. Milestone 16, issues #243 to #249 and #258. The design (private to Sandip): https://claude.ai/artifact/QYk4R4jcSdJRP3oGEGASLh.

## Decisions

- **2026-12-23, Sandip:** "the unit of display is a story and not the newsletter", like the New York Times site or a news app, on the Mac and the iPhone.
- **2026-12-23, Sandip:** "change the design but dont delete the current design. Just disable it so that I can revert to it in future if i need to." So today's design (the Mac's queue and three panes, the iPhone's deck) stays in the code, complete and tested. A Design choice in Settings switches between Stories and Newsletters on each device, and one constant sets which is the default.
- **Newsletters stayed the default until the last piece** (#249), so each piece could merge and deploy without a half-built front page in front of anyone. Stories is the default since.
- **Text only.** Stories have no pictures of their own.

## The pieces

1. **A topic for each story** (#243). Built.
2. **The front page API** (#244). Built.
3. **The Mac front page and the design switch** (#245). Built.
4. **The iPhone front page** (#246). Built.
5. **A page for one story** (#247). Built.
6. **Save and rate one story** (#248). Built.
7. **Stories becomes the default** (#249). Built.

## A topic for each story (#243)

The front page groups stories by topic, and a topic used to belong to the whole newsletter, so every story in a digest would have landed in one section.

- **Jev picks it**, in the call that already decides News or Learning (`topicQuestion` in `services/ingest/src/jev.ts`): the options are the reader's stored topics with their descriptions. No new model and no extra call for a new story.
- **Only from the list.** An answer that is not one of the reader's topics is dropped, and the story goes by its newsletter's topic until a later run asks again.
- **Stories shelved before this** are asked only for a topic, and only `topic` is written, so Sandip's moves, shelves and read states cannot change. After each ingest, up to 200 of the last 14 days' (`TOPIC_CATCH_UP`), newest first; `pnpm shelves --days N` does the rest. Replacing the topic list catches up the same way.
- **Returned** by `GET /issues/{id}/stories` as `topic`, absent until picked.
- **Not measured yet:** how often Jev's topic is the one Sandip would pick. There are no labels for it; look at the sections once the front page shows them.

## The front page API (#244)

`GET /front` lays out the page; `packages/core/src/front.ts` decides what goes where and `services/api/src/front.ts` reads what it needs. No model call.

- **Ranked by story.** The Summary's formula (`rank`): the newsletter's track record, closeness to the reader's interests and ratings, freshness. The closeness is now the story's own, so a digest's one good story can lead without the rest of it.
- **One event, one story.** Stories of the same event (#15) show once, as the best-scored one, with the other newsletters named. Once the reader has read any newsletter's story of an event, it is off the page: they know the news.
- **Three days**, or two weeks for a reader whose last three days hold fewer than 30 unread News stories.
- **Today's five hold still.** They are kept the first time a full five is shown that day, as the Summary's are, so "2 of today's five" means the same all day. A short five is not kept, so a page opened before the morning's mail can still fill.
- **At most two from one newsletter** in the five, and in a section's first four, unless that leaves them short.
- **Sections follow the reader's topic list**, in its order, so the page keeps its shape from day to day. Stories with no topic on the list come last.
- **Left out:** promos, muted newsletters, and News from newsletters read, archived or saved for later as a whole. Learning stories go only by their own state.

## The Mac front page and the design switch (#245)

- **The switch:** Library > Settings > Design, Stories or Newsletters, on this device. `web/src/design.ts` holds it, and `DEFAULT_DESIGN` there is the one constant for everyone who has not chosen. A choice is kept even when it equals the default, so changing the default never moves a reader who chose.
- **Nothing of today's design changed.** The Stories design has its own frame and page; the console only takes its top bar as an option. Checked by running main beside this branch in mock mode and comparing every element's text, class, colour, font and position on 15 screens (eight Mac, seven phone): identical.
- **The lead** shows the other newsletters' own headlines for the same news. When no other newsletter carried it, the second of the five goes under it, so the column does not end early. A long headline is set smaller.
- **A section** shows its best four; its heading and the topic row open the topic's page, with all of them (up to eight) and a way to every newsletter on it. A section with fewer than four gives its first story the room.
- **Stories without a topic** come last, under "More stories".
- **Why a story ranks where it does** is not on the front page. It is on the story's own page (#247).
- **Learning and Saved** are the console's own queues. (Saved became a page of its own with #248.)

## The iPhone front page (#246)

- **Today is the front page** while the design is Stories; the deck and its list are there while it is Newsletters. Settings now offers the choice on both devices, each for itself.
- **Browse is the list of newsletters**, so the Mac's `/news` opened on the iPhone goes to Browse in the Stories design. In the other it goes to the deck, as before.
- **Only two stories of the five have a summary**, and only the first in each section, so a screen holds more headlines.
- **The date** sits beside the title, so the Continue pill keeps its place at the right.
- **Back returned to the top** when a view was ready at once, in both designs: `useScrollMemory` put the place back, then took the view for one reached by a link and scrolled up. It now remembers how the view was reached.
- **Checked** in mock mode at 390 px, light and dark; with the switch on Newsletters, 14 screens (11 iPhone, three Mac) were compared with the app from before milestone 16, element by element, and match.

## A page for one story (#247)

`/story/<issue>/<n>`, from both front pages. On it: the headline, the newsletter as the byline, why it ranks where it does, the summary, the newsletter's own words, the ways to the full newsletter and the source, who else covered it, How this evolved, related stories and the next story.

- **The newsletter's own words** are found, not written: `storyPassage` in `packages/core/src/passage.ts` weighs each paragraph of the issue's kept text against every story in it, by the headline, the names and the summary, and a word counts for more the fewer paragraphs hold it. The passage starts under the story's heading and ends at the next heading or the next story, at about 1,100 characters. An issue with one story shows how it opens. No model call.
- **Nothing rather than the wrong story.** When a story's part cannot be told apart, the page says so and points to the full newsletter.
- **The source check's `passage` was not reused:** it hands Claude the paragraph with its neighbours, which in a digest are other stories.
- **Reading it marks the story read, not the newsletter**, for News as well as Learning. Kept open for two seconds it also logs a peek (#56), so History and the subscription audit still see that newsletter being read.
- **Open full newsletter** goes to that story in its issue, as before, and that does mark the newsletter read.
- **The next story** is the next one down the front page not read yet. It takes this story's place in the browser's history, so Back always leads to the front page, at its place. J and K do the same on the Mac.
- **The front page is not laid out again** from a story's page, so nothing has moved on the way back.
- **Archive** puts the story away and returns to where it was opened from, with Undo.
- **With the design on Newsletters** the URL opens the story in its newsletter instead.
- **Takes and the source check** stay with the story in the full newsletter.
- **Not measured yet:** how often the passage is right on real newsletters. The tests use a digest and an essay shaped like the real ones, and dev's TLDR fixture, now a small digest.

## Save and rate one story (#248)

- **On the story's page**, five actions: Useful, Not useful, Save, Follow and Archive. Y, N, S, F and E on the Mac, a bar at the bottom on the iPhone.
- **Apart from the newsletter.** A story's save, thumb and state are its own. Saving or rating it leaves the newsletter's as they are, and the other way round, so going back to the Newsletters design shows every newsletter as it was left.
- **A thumb counts for the newsletter and for the subject.** It adds to the newsletter's thumbs, which rank everything it sends, and the story's own text teaches the ranking what Sandip likes, more exactly than a whole digest could. The Summary, the front page and the subscription audit all read it.
- **Saved** lists stories first, then newsletters. On the Mac's Stories design it is a page with the two side by side, where a newsletter opens in the console; on the iPhone, one list with two headings. In the Newsletters design saved stories show above the queue, only when there are some, so nothing saved is out of reach after switching back.
- **Archiving a saved story takes it off Saved**, as with a newsletter, and Undo puts both back. An archived story cannot be saved.
- **What could have lost a thumb:** `pnpm rebuild-senders` recounts each newsletter from its issues, and a forced re-split replaces an issue's stories. The first now counts story thumbs, and the second carries the save and the thumb to the new story with the same link or headline.

## The success measure counts stories (#258)

- **Why:** the PRD's aim is that 3 of each day's five are useful. Status worked that out from the five newsletters the Summary showed, and the Stories design never opens the Summary, so the number would have stopped moving once Stories became the default.
- **Now** a day's five are whatever was shown first that day: the Summary's newsletters, the front page's stories, or both when both were opened. A story goes by its own thumb, not its newsletter's.
- **Nothing was kept again or moved.** The front page has logged its five since #244, so days since then count at once.

## Stories is the default (#249)

- **Both devices open on the front page of stories**, unless a design was chosen in Settings on that device; a choice is never overridden.
- **To go back on one device:** Library > Settings > Design > Newsletters. The queue and the deck are as they were, with everything saved, rated and archived since.
- **To go back for everyone:** set `DEFAULT_DESIGN` in `web/src/design.ts` to `"newsletters"` and merge. Nothing else has to change.
