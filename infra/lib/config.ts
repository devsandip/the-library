export type Stage = "dev" | "prod";

export const REGION = "us-east-1";

/** Path the app is served under, on sandip.dev and on its own distribution. */
export const BASE_PATH = "/nutgraf";

/** Where the app was until 2026-10-12. Every URL under it moves, with a 301, to the same place under BASE_PATH. */
export const OLD_BASE_PATH = "/thelibrary";

/** Cognito managed-login domain prefix (prod). Fixed so the CSP can name it before the pool exists. */
export const COGNITO_DOMAIN_PREFIX = "thelibrary-sandip";
export const COGNITO_DOMAIN = `https://${COGNITO_DOMAIN_PREFIX}.auth.${REGION}.amazoncognito.com`;

export const PUBLIC_ORIGIN = "https://sandip.dev";

/**
 * Cognito's mail (#222): sent through SES from the domain, verified in SES with DKIM outside this
 * repo, in an account out of SES's sandbox. Sign-in codes need it.
 */
export const MAIL_DOMAIN = "sandip.dev";
export const MAIL_FROM = `no-reply@${MAIL_DOMAIN}`;
export const MAIL_FROM_NAME = "Nutgraf";

/**
 * srcdoc iframes inherit this policy, so it must allow newsletter images and inline styles.
 * Scripts stay locked to the app's own files. Fonts too: the app uses system fonts, and a
 * newsletter's own web font falls back to its font stack (none of 150 issues had one, #83).
 * See docs/architecture.md section 8.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data:",
  "font-src 'self' data:",
  `connect-src 'self' ${COGNITO_DOMAIN}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

/** Alarm emails (SNS subscription must be confirmed once from the inbox). */
export const ALARM_EMAIL = "dev.sandip@gmail.com";

/** On since Gmail was connected and the backfill ran (2026-10-09, build plan R5). */
export const INGEST_SCHEDULE_ENABLED = true;

/**
 * Keys bound to readers (milestone 13 of docs/features/multi-reader.md): on, each request reads
 * and writes its reader's items and ingest the owner's; off, today's keys. Prod turns on only once
 * Sandip's items are copied to Sandip's keys (`pnpm move-to-reader`).
 */
export const READER_KEYS: Record<Stage, boolean> = { dev: true, prod: false };

/**
 * Who can get an account (#225): `closed`, only the ones there are; `invited`, also whoever
 * `pnpm invite` adds; `open`, anyone with an email address, from the sign-in page. Opens to
 * everyone only at launch, once mail in is built: a reader without it has nothing to read.
 */
export type SignUp = "closed" | "invited" | "open";
export const SIGN_UP: SignUp = "closed";

/**
 * The switch, refused while today's keys are on: there every account reads the one library, so a
 * new reader would open the owner's mail.
 */
export function allowedSignUp(signUp: SignUp, readerKeys: boolean): SignUp {
  if (signUp !== "closed" && !readerKeys) {
    throw new Error(
      `SIGN_UP is "${signUp}" with READER_KEYS off: every account would read the owner's library. ` +
        "Turn READER_KEYS on first (docs/features/multi-reader.md, milestone 13).",
    );
  }
  return signUp;
}
