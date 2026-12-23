# Email codes are live

2026-12-23 12:40. Previous: [2026-10-30-1840-email-codes-wait-on-one-command.md](2026-10-30-1840-email-codes-wait-on-one-command.md)

## What happened

I came back after eight weeks and ran the one command the last entry was waiting on. My account now has its authenticator as its preferred MFA. Then the two staged changes went out in order: MFA optional, then sign-in with a code by email. Someone without an authenticator can now sign in with only an email address. Sign-up is still off, so there is nobody to do it yet.

It took three merges, not two. The first change stopped at dev, on a test that has nothing to do with signing in: how two newsletters covered the same story. It failed again on a re-run. The easy reading was that Claude's answer varies, and that was the first thing I was told. It was wrong.

The bug was real and it was on prod. Takes sends Claude a numbered list of stories and needs the numbers back. The form Claude fills in never said so. On some requests it wrote the headline instead, the code did not recognise it, and the app said only one newsletter carried the story. What tipped it was the wording of the request, and the request holds the date. The same day failed every time. Another day passed.

The form now lists the numbers it accepts. The test's own request, sent with 40 dates, went from 13 wrong answers to none. That pair of stories was unusually good at triggering it: on 80 other made-up examples the old form failed twice. Seven other features ask Claude for ids in the same loose way. All were measured, 1,240 replies, and none had the fault, so none were changed.

## Why

Waiting a day would have made the deploy pass and left the bug where it was. The test did its job by accident: another test in the same file moves the fixtures to today, so this one asks a slightly different question every day.

## Where we are now

Prod has email codes, and settings that read as planned. What has not been done is anyone using them: I have not signed in since the change, no code has reached a real inbox, and no email-only account has signed in. After that comes my prod move to reader keys, still waiting since October, then how sign-up opens and how other readers get their mail in.

## Decisions

- Merge in order, each only after the one before it was live. Cognito refuses both changes in one update.
- Fix the Takes bug before going on, in its own pull request, instead of re-running until it passed.
- Leave the other seven features alone, since they measured clean.

## Direction changes

- Was: PR 235, then PR 236. Now: PR 235, a Takes fix (PR 242), then PR 236.
- Was: a failing Takes test is a timing problem, like the others on #227. Now: it was a bug of its own (#241).

## Needs revisit

- My sign-in on prod, and a sign-in with an emailed code (#223).
- A "Forgot password?" mail from no-reply@sandip.dev (#222).
- The prod move, then PR 207 (#200).
- If the Claude model changes (#85), measure the ids again (#250).
