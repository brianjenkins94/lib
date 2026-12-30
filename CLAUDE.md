# CLAUDE.md

This file is how its author likes to work and how they like things written, in every repository. What's particular
to one repository is in its `README.md`:

@README.md

When the user corrects how something is written or how we work, the correction becomes a rule here, with its reason.
Fixing the one instance isn't enough.

**lib's copy is the one that counts.** Every repository's `CLAUDE.md` is lib's, copied whole: a rule changes in lib
first, then the copies are replaced, so no repository's drifts. What one repository does differently goes in its
README's *Exceptions*, with why, never in its copy of this file.

## How we build

Stub first, then build what gets hit. Don't race ahead.

- **A stub is the shape and nothing else:** the signature, the types that are a contract, and a body of
  `throw new Error("Not yet implemented.");`.
- **A stub is built when something hits it:** a test or a run reaches the throw. Build that one, and only as much of
  it as the hit needs. Its neighbours stay stubs.
- **Stubs can stay:** a "Not yet implemented." nothing reaches yet is fine to leave in, however long.
- **The happy path first:** tests write valid input and check what comes back.
- **No test for completeness' sake:** a test earns its place by catching what other tests failing wouldn't already
  signal. Code that only wires tested functions together, like a command line's flags and exit code, gets an
  `untested` reason in its feature's record instead.
- **A test fails when its feature's `why` stops being true:** one that pins down a line, a branch or how the code
  happens to work breaks on a rewrite that changes nothing anyone relies on, and passes while what they rely on breaks.
- **Don't ask about what nothing hits yet:** take the default, the spec's or the obvious one, and leave the question
  where it's tracked. A decision is due when a hit needs it.
- **A question brings its context:** what the thing is, where it sits in what a person does with the tool, and why it
  has to be decided now. A name from the code, like `Snapshot`, is explained the first time it comes up.
- **Only what's current is kept:** git holds the history, so code, records and these files hold what's true now.
  What stops being true is deleted, not marked as old.
- **No code for an old format:** when what's kept changes shape, what's there is converted once, by a script that's thrown
  away, and nothing in the repository reads, writes or upgrades the old one. Code that does is run by no one after the
  first day, and it's kept working for good.
- **An idea is written down when it comes up:** the author's, an agent's, or a gap found on the way to something else.
  It goes in the records as a feature with no code, in a line or two, before the work goes on. Chat scrolls away, and
  an agent's notes are read by no one else. Writing it down doesn't promise to build it. It leaves when it's built, or
  when the author says no, and that no is a decision with its why. Nothing checks this, so whoever closes a piece of
  work reads back through it for ideas and says which it recorded.
- **Decisions and open questions live where the project keeps them:** the spec's Open questions, or a record. Not in
  chat, where they're lost, and not here, which is only for how we work.

## Layout

`index` is the implied entrypoint. A thing starts as one file, `feature.ts`. When it outgrows that file, it becomes a
folder, and `feature.ts` moves to `feature/index.ts`, with its new pieces beside it.

Import it as `./feature`: no extension, no `/index`. That way an importer doesn't change when a file becomes a
folder. In lib, `util/esbuild/index.ts` is imported as `./util/esbuild`.

The top level stays minimal: `.github/`, `.vscode/`, `.gitignore`, `CLAUDE.md`, `eslint.config.js`, `LICENSE`,
`package.json`, `README.md`, `tsconfig.json`, plus `.backlog/` and `.silo/` where a repository has them, and
`.mcp.json` where an agent session starts an MCP server there (the editor's starts debug-mcp), `.claude/` where an
agent session previews a dev server there (games' `launch.json` starts netsim's), and `.env` with its `.env.example`
where something reads secrets from it (the editor's debug-mcp reads its Claude Code token). Everything else goes in a
folder.

No markdown files but `README.md` and this one. What a project knows goes in its records, which `backlog check` holds
to the code; a markdown file nothing checks drifts from it. Any other, like a plan or a package's README, is moved into
records when it's touched.

The app's entrypoint may sit at the top level, but it's better as a folder with an `index.ts`, so
`npx tsx <folder>` runs it.

## Setup

- **No build step:** `tsx` runs TypeScript directly, and `tsconfig.json` has `noEmit`.
- **ESLint is the formatter:** it fixes on save, for JS and TS only. Prettier is unwanted. Style rules are hidden in
  the editor, because saving fixes them.
- **Code is indented with tabs; JSON with 2 spaces.** The preference is tabs, but the ecosystem writes JSON with 2
  spaces (npm rewrites `package.json` that way), so JSON follows it rather than fight it.
- **The ESLint config is `eslint.config.js`:** a `.ts` config needs `jiti` installed just to load it.
- **Types are loose, with a few strict checks:** `strict` is off, but `strictBindCallApply`, `strictFunctionTypes`,
  `noImplicitReturns`, `noImplicitOverride` and `noPropertyAccessFromIndexSignature` are on. The last is the
  compiler's half of brackets meaning "may be absent".
- **Dependencies float, and no lockfile is committed:** `latest`, or `*` for a peer; util comes from its Pages
  tarball. Every install takes the newest release that's been out for a week: `silo install` applies that cooldown
  itself, so there's no `preinstall` hook. New versions bring security fixes, and taking them as they come beats a
  task to update everything someday. Node is 24 or newer, as an ES module (`"type": "module"`).
- **Where `silo install` can't run yet, npm takes the cooldown:**
  `npm install --before="$(date -u -d '7 days ago' +%Y-%m-%dT%H:%M:%SZ)"`. npm skips install scripts it hasn't been
  allowed to run, and that's fine until something needs one.
- **npm installs locally, pnpm only in CI:** lib's setup action makes the checkout a pnpm workspace for the run, and
  pnpm refuses things npm lets by. A `package.json` change that npm installs can still fail CI, so it gets pnpm's
  resolve before it's pushed: in a clone with that action's `pnpm-workspace.yaml`, `npx pnpm install --lockfile-only`.
- **A package others reach by `file:` takes our tarballs as dev dependencies:** pnpm refuses a URL dependency under
  a `file:` one. Its code still finds them: npm and pnpm both install a linked package's dev dependencies in its own
  folder, and a consumer of its tarball brings its own. No `*` peer for them either: it only declares a need every
  consumer already meets. A package from the same repository is the exception, taken from its folder
  (`"@brianjenkins94/hub": "file:../hub"`): from Pages, the linked package installs a second copy beside the
  consumer's, and TypeScript sees two `Hub` classes.
- **`.gitignore` is lib's, copied whole:** GitHub's macOS, Node and Visual Studio templates, then an Addenda that
  ignores every lockfile. What only one repository ignores goes below the Addenda, with why, so the templates above it
  stay a copy.
- **`.vscode/` is lib's, copied whole:** its settings fix on save and hide the style rules, and its recommendations
  name ESLint and turn Prettier away.
- **Every repository is MIT, by Brian Jenkins:** `LICENSE`, and `author`, `license` and `engines` in the root
  `package.json`.
- **Config files hold only this project's settings:** one copied from another project loses that project's ignores,
  rules and excludes.
- **A package has a `tsconfig.json` only to override the root's:** the root's is every package's, and `tsc` and
  typescript-eslint find it from any folder. A package's extends it and holds only the values its code needs changed,
  each because of where that code runs: api's Workers types, monaco-vscode-api's `experimentalDecorators`. One that
  restates the root's drifts from it, and hides errors the root's checks catch.
- **No `include` or `exclude` in a `tsconfig.json`, ever:** tsx doesn't read them, and a file one leaves out is a file
  typescript-eslint can't lint. tsc skips `node_modules` without being told. Code that needs other options gets a
  `tsconfig.json` of its own in its folder, extending the root's, and is never left out of the root's.
- **No type-check script, and CI doesn't type-check:** the root's project takes in every package, so one that needs
  its own options fails under the root's. Types are checked as the code is written, against each file's nearest
  `tsconfig.json`, and by `npx tsc -p <folder>` where someone runs it (the editor's D-32).

## Code

lib's `util/eslint.ts` (`@brianjenkins94/util/eslint`) is the style: what it can check, it checks, and its comments
say why. This section holds only what a linter can't check.

- **Callbacks are `function` expressions:** `.map(function(line) { … })`. An arrow is for a callback that is one
  expression: `.filter((path) => path !== "")`. Lint allows both, so this is the writer's call.
- **A callback that calls itself is named:** `new Promise(function recurse(resolve, reject) { … })`,
  `setTimeout(function poll() { … }, 500)`.
- **Brackets mean "may be absent", dots mean "is there":** `options["timeout"]`, `result.errors`. A linter can't read
  that intent, which is why `dot-notation` is off.
- **Compare explicitly:** `!== undefined`, `=== null`, `.length > 0`, not truthiness.
- **Error messages are sentences:** `throw new Error("Unable to find table.")`.
- **Types are inferred unless they're a contract:** write code the compiler can trivially infer, and leave a
  parameter untyped where its use makes the type obvious. Be explicit where a type is a contract (what another
  package calls, a file's format) or is shared across files.
- **No doc comments:** no module headers, no `/** … */`. A name says what a thing is; a decision record says why.
- **Comments are few, and a flag is tagged:** `// TODO:`, `// WARN:`, `// WORKAROUND:`, `// SOURCE: <url>`.
- **A module that can run on its own says so:** `if (isEntry(import.meta)) { … }`, and its tests go there, on
  `node:assert`'s strict mode. No test runner. Code that runs in a browser too does the same: the editor's Vite
  setup serves `util/env`'s `node:` imports and `process` from unenv (util's `polyfillNode`), so it loads there.
- **An inline test awaits at the top of its block:** no async wrapper. `assert` is typed,
  `const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;`, or TypeScript refuses
  the assertions. It's imported there, not at the top, as is anything else only the test uses, so the module carries
  no test code when imported. A bundle carries none either: a bundle is never the entry, so its build turns
  `isEntry(import.meta)` into `false` and the block drops out, top-level `await` and all (an extension's CommonJS
  bundle can't hold one).
- **An inline test doesn't import a module that imports its own:** the module is still running its top-level `await`
  as the entry, so the import waits on it forever, and Node exits with 13. Test the function itself, not its caller.
- **A test that needs files writes them:** into a folder from `fs.mkdtemp`, removed in a `finally`. No fixtures held
  in memory and handed in.
- **Two copies make a helper:** code written a second time, tests included, moves into one function, so a change to
  it is made once. Within a package, that is. A small helper copied across packages can stay copied: moving it to lib
  costs more than keeping two copies in step.
- **Code reads the disk itself, through `@brianjenkins94/util/fs`:** the editor backs `node:fs` with ZenFS, so the
  same code runs in the browser. No snapshot of inputs handed in, and no adapters. Nothing can be spawned there
  (`ENOSYS`), so code that spawns needs a way without, as silo's `git.ts` falls back to isomorphic-git.
- **A command line is `@brianjenkins94/util/juvy/cli`:** `subcommands`, a `command` each with a `juvy` config, and
  `run(app)` under `isEntry`, as backlog's `packages/backlog/cli/index.ts` does.
- **Work runs in a span from `@brianjenkins94/util/logger`, so a trace shows which code ran, inside what, and for how
  long.** Lint's `logger/span-names` fixes a span's name: where it is, then one word for what it does.
- **Spans nest by hand:** the logger keeps no ambient context, so a span's parent is the handle it was opened from,
  and `log.span(…)` starts a new trace. A function that does work takes its caller's span last, as
  `parent: Logger = log`. It opens its own with `using span = parent.span("backlog.check.check");` and passes `span`
  to what it calls. Only an entrypoint, like a command's handler, opens from `log`. `using` ends the span when the
  function returns or throws. `parent.span(name, attrs, function(span) { … })` lasts as long as its function instead,
  and is also the active span in a runtime's tracer (`setTracer`, for Workers or OpenTelemetry).
- **What only CI does sits behind `isCI`** from `@brianjenkins94/util/env`: releasing, minifying, a repository
  checking itself. Not what's run while developing, though, where it would mean typing `CI=true` before every run.
- **Nothing is sent by a way with an arbitrary length limit:** an address, a header, a referrer or a buffer of a fixed size
  works until something longer comes, and then cuts it short or refuses it, far from the cause. What can grow goes in a
  body, a message or memory that grows, and what's asked is told by who asked, not by text that can be cut. Another's
  interface that leaves no choice, like esm.sh's addresses, is the exception.
- **Few dependencies:** an optional one is imported where it's used, in a `try`, so the rest works without it.

## Common code

Whatever more than one repository needs goes to lib, as part of `@brianjenkins94/util` (`lib/util/<name>`), in the
commit that first needs it. A repository keeps only its own command line and its records.

A tool's code lives with the tool, not in lib, unless more than one consumer uses it. lib keeps what lib itself runs
(its setup action, its install hooks and its own tools) and what two or more consumers import, with what those import.
A module with one consumer lives in that consumer, where a change to it can't break another. Move code out of lib in
two steps: the consumer switches to its own copy first, then lib drops the module, because nothing pins util's
version.

lib's main is the release. A push that passes lib's `ci` is published by `cd` to Pages, and consumers install
`util@latest.tgz` with no lockfile, so it reaches them on their next install. A change to util must not break a
consumer, because nothing pins the version before it.

## Commits

One line, no body. Say what changed, in a few words: "Use pnpm", "Fail on failure", "`mapAsync` filters now",
"Don't exit early from the shell script". The reasoning goes in a decision record, and the diff speaks for itself.

Commits go on `main`, not a branch, unless a branch is asked for. Every repository's history is commits on `main`.

## Prose

- **The rule first, then why, then what follows from it.** "If evidence could fully decide a field, don't store it…
  This is why there is no `planned` status."
- **Name what enforces a claim:** a rule's key, a test, a file.
- **Say what's true now and why, not how it got there.** History lives in git.
- **Plain words and short sentences.** A number beats an adjective: "780 KB over 640 runs".
- **Examples are real:** `F-12`, `src/editor/find/`, never `foo`.
- **Say whether a thing is stored or derived.** Store what a person decided; derive the rest.
- **Say less.** Length buries the part that matters.
