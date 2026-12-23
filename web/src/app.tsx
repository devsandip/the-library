import { useEffect, useState } from "preact/hooks";
import { LocationProvider, useLocation } from "preact-iso";
import { HttpLibraryApi } from "./api.js";
import { Auth } from "./auth.js";
import { BASE, loadConfig } from "./config.js";
import { Ctx, type AppContext } from "./context.js";
import { LibraryProvider } from "./library.js";
import { useMedia, WIDE } from "./media.js";
import {
  browseHref,
  DEFAULT_BROWSE,
  frontHref,
  libraryHref,
  parse,
  redirect,
  savedHref,
  todayHref,
  type Screen,
} from "./paths.js";
import { useDesign } from "./design.js";
import { Console } from "./mac/console.js";
import { FRONT_KEYS, FrontPage } from "./mac/front.js";
import { SAVED_KEYS, SavedPage } from "./mac/saved.js";
import { StoriesFrame, type StoriesTab } from "./mac/stories.js";
import { STORY_KEYS, StoryPage } from "./mac/story.js";
import { History } from "./pages/history.js";
import { Newsletter, Newsletters } from "./pages/newsletters.js";
import { Ask } from "./pages/ask.js";
import { Audit } from "./pages/audit.js";
import { Tuneup } from "./pages/tuneup.js";
import { Following } from "./pages/following.js";
import { HIGHLIGHTS } from "./features.js";
import { clickInPlace } from "./nav.js";
import { setReaderZone } from "./zone.js";
import { Highlights } from "./pages/highlights.js";
import { Onboarding } from "./pages/onboarding.js";
import { Predictions } from "./pages/predictions.js";
import { Search } from "./pages/search.js";
import { Settings } from "./pages/settings.js";
import { Status } from "./pages/status.js";
import { Browse } from "./phone/browse.js";
import { PhoneFront } from "./phone/front.js";
import { LibraryHome } from "./phone/library-home.js";
import { Reader } from "./phone/reader.js";
import { Saved } from "./phone/saved.js";
import { PhoneStory } from "./phone/story.js";
import { Today } from "./phone/today.js";
import { BrowseIcon, LibraryIcon, SavedIcon, TodayIcon } from "./components/icons.js";
import { ToastProvider, ToastView } from "./components/toast.js";

type Boot =
  | { kind: "loading" }
  | { kind: "ready"; ctx: AppContext; onboarded: boolean }
  | { kind: "error"; message: string };

async function boot(): Promise<{ ctx: AppContext; onboarded: boolean }> {
  const cfg = await loadConfig();
  // Build-time flag first: production builds drop the mock entirely, and no config.json can
  // switch a production build into mock mode.
  if (import.meta.env.VITE_MOCK === "1" && cfg.mock) {
    const { MockLibraryApi } = await import("./mock.js");
    return started({ cfg, api: new MockLibraryApi() });
  }
  const auth = new Auth(cfg);
  if (location.pathname === `${BASE}/auth/callback`) {
    const back = await auth.completeSignIn(new URL(location.href));
    history.replaceState(null, "", back);
  } else if (!(await auth.accessToken())) {
    await auth.signIn();
  }
  return started({ cfg, auth, api: new HttpLibraryApi(cfg, auth) });
}

/**
 * The reader's time zone before the first screen, so no date shows in another zone first (#185),
 * and whether they have been through onboarding (#221).
 */
async function started(ctx: AppContext): Promise<{ ctx: AppContext; onboarded: boolean }> {
  const onboarded = await ctx.api.settings().then(
    (s) => {
      setReaderZone(s.timeZone);
      return s.onboarded !== false;
    },
    () => true,
  );
  return { ctx, onboarded };
}

/** Library's pages are the same on both devices. */
function libraryPage(screen: Screen, wide: boolean) {
  switch (screen.name) {
    case "search":
      return <Search q={screen.q} sort={screen.sort} wide={wide} />;
    case "ask":
      return <Ask q={screen.q} wide={wide} />;
    case "following":
      return <Following wide={wide} />;
    case "highlights":
      return HIGHLIGHTS ? <Highlights wide={wide} /> : <NotFound />;
    case "predictions":
      return <Predictions view={screen.view} wide={wide} />;
    case "history":
      return <History day={screen.day} wide={wide} />;
    case "audit":
      return <Audit wide={wide} />;
    case "tuneup":
      return <Tuneup wide={wide} />;
    case "newsletters":
      return <Newsletters wide={wide} />;
    case "newsletter":
      return <Newsletter slug={screen.slug} wide={wide} />;
    case "status":
      return <Status wide={wide} />;
    case "settings":
      return <Settings wide={wide} />;
  }
  return undefined;
}

function NotFound() {
  return (
    <section class="lib-page">
      <h1 class="page-title">Nothing here.</h1>
      <p class="empty-text">That link does not lead anywhere in Nutgraf.</p>
      <a class="btn line" href={`${BASE}/`}>
        Back to Nutgraf
      </a>
    </section>
  );
}

type Tab = "today" | "browse" | "saved" | "library";

const TABS: {
  id: Tab;
  label: string;
  href: string;
  Icon: (props: { on?: boolean }) => preact.JSX.Element;
}[] = [
  { id: "today", label: "Today", href: todayHref(), Icon: TodayIcon },
  { id: "browse", label: "Browse", href: browseHref(DEFAULT_BROWSE), Icon: BrowseIcon },
  { id: "saved", label: "Saved", href: savedHref(), Icon: SavedIcon },
  { id: "library", label: "Library", href: libraryHref(), Icon: LibraryIcon },
];

function tabOf(screen: Screen): Tab | undefined {
  switch (screen.name) {
    case "front":
      return "today";
    case "today":
    case "browse":
    case "saved":
    case "library":
      return screen.name;
    case "search":
    case "ask":
    case "following":
    case "predictions":
    case "history":
    case "newsletters":
    case "audit":
    case "tuneup":
    case "newsletter":
    case "status":
    case "settings":
      return "library";
  }
  return undefined;
}

/**
 * The phone's bottom bar: four tabs, always there except while reading. A tap on the tab you are
 * on goes to its start (Browse keeps its filters). In the Stories design Today is the front page
 * (#246), and a tap on it from there goes to the top.
 */
function TabBar({ screen, stories }: { screen: Screen; stories: boolean }) {
  const on = tabOf(screen);
  const hrefOf = (id: Tab, href: string) => {
    if (id === "today" && stories) return frontHref();
    return id === "browse" && screen.name === "browse" ? browseHref(screen.filters) : href;
  };
  const atFront = screen.name === "front" && !screen.topic;
  return (
    <nav class="tab-bar" aria-label="Main">
      {TABS.map(({ id, label, href, Icon }) => (
        <a
          key={id}
          class={`tab-item${on === id ? " on" : ""}`}
          href={hrefOf(id, href)}
          onClick={
            id === "today" && atFront ? (e) => clickInPlace(e, () => scrollTo(0, 0)) : undefined
          }
          aria-current={on === id ? "page" : undefined}
        >
          <Icon />
          {label}
        </a>
      ))}
    </nav>
  );
}

function Phone({ screen, stories }: { screen: Screen; stories: boolean }) {
  const reading = screen.name === "issue" || screen.name === "story";
  let view;
  switch (screen.name) {
    case "front":
      view = <PhoneFront topic={screen.topic} />;
      break;
    case "story":
      view = <PhoneStory key={`${screen.id}#${screen.n}`} id={screen.id} n={screen.n} />;
      break;
    case "today":
      view = <Today mode={screen.mode} />;
      break;
    case "browse":
      view = <Browse filters={screen.filters} />;
      break;
    case "saved":
      view = <Saved />;
      break;
    case "library":
      view = <LibraryHome />;
      break;
    case "issue":
      view = (
        <Reader
          key={screen.id}
          id={screen.id}
          story={screen.story}
          deep={screen.deep}
          hl={screen.hl}
        />
      );
      break;
    default:
      view = libraryPage(screen, false) ?? <NotFound />;
  }
  const full = screen.name === "today" && screen.mode === "brief";
  return (
    <div class={`phone${reading || full ? " reading" : ""}`}>
      <main class="phone-main">{view}</main>
      {!reading && !full && <TabBar screen={screen} stories={stories} />}
      <ToastView />
    </div>
  );
}

/** The Stories design's own pages on the Mac: the tab they are under, and what their keys do. */
const FRAME_TABS: { [name in Screen["name"]]?: { on: StoriesTab; keys: string[] } } = {
  front: { on: "stories", keys: FRONT_KEYS },
  story: { on: "stories", keys: STORY_KEYS },
  saved: { on: "saved", keys: SAVED_KEYS },
};

/**
 * Phone up to 760 px (four tabs), the Mac's console above. Old URLs and the other device's URLs
 * are sent to their place first, so a bookmark or a link opened on the wrong device still lands.
 * In the Stories design both open on the front page (#245, #246). The Mac keeps the console's
 * panes for Learning, Saved and Newsletters; the phone keeps its other three tabs.
 */
function Shell() {
  const wide = useMedia(WIDE);
  const { path, query, route } = useLocation();
  const stories = useDesign() === "stories";
  const to = redirect(path, query, wide, stories);
  useEffect(() => {
    if (to) route(to, true);
  }, [to]);
  if (to) return null;
  const screen = parse(path, query);
  const page = () =>
    libraryPage(screen, true) ?? (screen.name === "not-found" ? <NotFound /> : undefined);
  // Saved is a page of its own in the Stories design (#248); a newsletter from it opens the panes.
  const panes = screen.name === "queue" || (screen.name === "saved" && !stories);
  return (
    <ToastProvider wide={wide}>
      {!wide ? (
        <Phone screen={screen} stories={stories} />
      ) : stories && !panes ? (
        <StoriesFrame on={FRAME_TABS[screen.name]?.on} hints={FRAME_TABS[screen.name]?.keys}>
          {screen.name === "front" ? (
            <FrontPage topic={screen.topic} />
          ) : screen.name === "story" ? (
            <StoryPage key={`${screen.id}#${screen.n}`} id={screen.id} n={screen.n} />
          ) : screen.name === "saved" ? (
            <SavedPage />
          ) : (
            page()
          )}
        </StoriesFrame>
      ) : (
        <Console screen={screen} page={page()} stories={stories} />
      )}
    </ToastProvider>
  );
}

export function App() {
  const [state, setState] = useState<Boot>({ kind: "loading" });

  useEffect(() => {
    boot().then(
      (ready) => setState({ kind: "ready", ...ready }),
      (err: Error) => setState({ kind: "error", message: err.message }),
    );
  }, []);

  if (state.kind === "loading") return <p class="boot">Opening Nutgraf…</p>;
  if (state.kind === "error") {
    return (
      <main class="boot">
        <p>Nutgraf could not start: {state.message}</p>
        <button type="button" class="btn fill" onClick={() => location.reload()}>
          Try again
        </button>
      </main>
    );
  }

  if (!state.onboarded) {
    return (
      <Ctx.Provider value={state.ctx}>
        <Onboarding onDone={() => setState({ ...state, onboarded: true })} />
      </Ctx.Provider>
    );
  }

  return (
    <Ctx.Provider value={state.ctx}>
      <LocationProvider scope={BASE}>
        <LibraryProvider>
          <Shell />
        </LibraryProvider>
      </LocationProvider>
    </Ctx.Provider>
  );
}
