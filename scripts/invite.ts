/**
 * Invite a reader (#225): makes their account on prod, with no password. They sign in with their
 * email address and the code Nutgraf mails them.
 *   AWS_PROFILE=admin pnpm invite reader@example.com
 * Only while sign-up is by invitation or open (`SIGN_UP` in infra/lib/config.ts), going by what is
 * live: the prod stack's `SignUp` output. The stack refuses to leave "closed" until each reader has
 * their own library, so an invited reader never sees the owner's.
 */
import { spawnSync } from "node:child_process";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";

const REGION = "us-east-1";
const STACK = "TheLibrary-prod";

function refuse(why: string): never {
  console.error(why);
  process.exit(1);
}

const email = (process.argv[2] ?? "").trim().toLowerCase();
if (!/^[^\s@-][^\s@]*@[^\s@]+\.[^\s@]+$/.test(email)) {
  refuse("Usage: AWS_PROFILE=admin pnpm invite reader@example.com");
}

const stack = (
  await new CloudFormationClient({ region: REGION }).send(
    new DescribeStacksCommand({ StackName: STACK }),
  )
).Stacks?.[0];
const out = (key: string) => stack?.Outputs?.find((o) => o.OutputKey === key)?.OutputValue;

const signUp = out("SignUp") ?? "closed";
if (signUp !== "invited" && signUp !== "open") {
  refuse(
    `Refusing: sign-up is ${signUp} on prod. To invite readers, set SIGN_UP in infra/lib/config.ts ` +
      "to invited and merge it (README, Sign-up).",
  );
}
const pool = out("UserPoolId");
if (!pool) refuse(`${STACK} has no UserPoolId`);

// No temporary password: with email codes allowed, Cognito then makes an account without one, ready
// to sign in. Cognito's own invitation is about that password, so it is not sent.
const made = spawnSync(
  "aws",
  [
    ...["cognito-idp", "admin-create-user", "--region", REGION, "--user-pool-id", pool],
    ...["--username", email, "--message-action", "SUPPRESS"],
    ...["--user-attributes", `Name=email,Value=${email}`, "Name=email_verified,Value=true"],
  ],
  { encoding: "utf8" },
);
if (made.error) throw made.error;
if (made.stderr.includes("UsernameExistsException")) refuse(`${email} already has an account.`);
if (made.status !== 0) refuse(made.stderr.trim());

console.log(`${email} has an account. Nutgraf has not written to them, so tell them:`);
console.log("  Open https://sandip.dev/nutgraf/ and sign in with this email address.");
console.log("  A code comes by email from no-reply@sandip.dev; there is no password.");
