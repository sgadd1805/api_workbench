# API Workbench

An Electron app for building, sending and debugging HTTP, GraphQL, gRPC, WebSocket and
Server-Sent Events requests against your own services.

Requests are sent from the Node main process, not a browser page, so only the headers a request sets
go out. The exceptions are `Host`, `Content-Length`, `Connection`, and default `Accept` /
`Accept-Encoding` / `User-Agent: api-workbench/1.0` headers when the request doesn't set its own.
There is no `Origin`, `Sec-Fetch-*` or `Accept-Language`.

## Installing

Download the newest version from [Releases](https://github.com/sgadd1805/api_workbench/releases). Node isn't needed.

| | File | Updates |
| --- | --- | --- |
| Windows 10, 11 | `…-windows-x64.exe`, installs for your user without administrator rights | in the app |
| macOS | `…-mac-arm64.dmg` (Apple silicon) or `…-mac-x64.dmg` (Intel) | in the app once releases are signed; until then it says when one is out |
| Linux | `API-Workbench-linux-x86_64.AppImage`, make it executable and run it | in the app |
| Debian, Ubuntu | `…-linux-amd64.deb` | says when one is out |

- **Updates** are looked for only when you ask, with **Check now** under Settings → Updates (also Help → Check for Updates…),
  or by itself every six hours if you turn that on there. A new version is downloaded in the background and installed when you
  quit, or at once with **Restart to update** in the status bar. Unsaved edits are saved first, and running tasks are named
  before they are stopped.
- **Unsigned releases** get a warning the first time: on Windows choose *More info → Run anyway*; on macOS open it once, then
  *System Settings → Privacy & Security → Open Anyway*.
- The data stays where it was when the app was run from its source, and uninstalling leaves it.

Making a release: [docs/RELEASING.md](docs/RELEASING.md).

## Running from source

```bash
npm install
npm start      # run the app
npm test       # unit tests (Node's built-in runner); the Tests workflow runs them on Windows, macOS and Linux
npm run dist   # installers for this system, in dist/
```

Use Node 22 LTS. Under newer Node versions, Electron's postinstall step can stop partway through
unpacking its binary, and `npm start` then fails with "Electron failed to install correctly".
Running it takes no build step: the main process is CommonJS and the pages load ES modules directly.

### Windows

The app runs on Windows 10 and 11 as well as macOS and Linux.

- **Starting it from source:** install Node 22 LTS, then double-click `start.bat`. It installs the dependencies
  the first time, then runs `npm start`. `npm install`, `npm start` and `npm test` also work from
  Command Prompt or PowerShell.
- **Terminal panel and tasks** run in Command Prompt by default. Windows PowerShell, PowerShell 7
  and Git Bash are offered when installed.
  - Commands written for macOS / Linux, such as `./mvnw spring-boot:run` or `./gradlew bootRun` in a
    shared `api-client.json`, run the Windows wrappers (`mvnw.cmd`, `gradlew.bat`) under Command
    Prompt and PowerShell.
  - Stopping a task stops everything it started.
- **Paths:**
  - `C:\…` paths work everywhere a file is asked for: code folder, `.proto` files, certificates,
    log files.
  - Paths inside the code folder are stored relative, with `/`, in request files and
    `api-client.json`, so they work for teammates on any OS.
  - Request file names avoid names Windows reserves (`con`, `nul`, `com1` …).
- **Log sources:**
  - **SSH** uses the OpenSSH client built into Windows 10 and 11 (Settings → Optional features →
    OpenSSH Client), with keys from `%USERPROFILE%\.ssh`.
  - **Kubernetes** and **Docker** need `kubectl` / `docker` on `PATH`.
  - **File** sources and log search need nothing extra.
- **Git panel** needs [Git for Windows](https://git-scm.com/download/win) on `PATH`.
- **Intercepting proxy:** the setup instructions show Command Prompt and PowerShell commands, plus
  `certutil` to trust the local CA for browsers and .NET.
- **Data** lives in `%APPDATA%\api-workbench\`, inside your user profile, which other users of the
  computer can't read. Secrets in it are encrypted with Windows DPAPI, so they only open for your
  Windows login on this PC.

**Setting the app up for a project (or asking an AI to):** see
[docs/CONFIGURING.md](docs/CONFIGURING.md). In short, write an `api-client.json` in the project's code
folder and the app offers to apply it. Every feature with saved settings can be set up this way; the
guide's feature map lists which key covers which feature.

## Features

### Organising requests
- **Projects → folders → requests**, with environments of `{{variables}}` per project.
  - **Right-click** any row for its menu: open, rename, duplicate, move to a folder or project, add
    to a feature, load test, delete. The same menu is on the `⋯` buttons.
  - **Double-click** (or F2) to rename in place. **Drag** requests between folders and projects, or
    onto a feature group.
  - Deleting happens at once, with **Undo** on the notification.
  - **Undo / redo any edit:** ⌘Z / Ctrl+Z and ⌘⇧Z / Ctrl+Y (outside text fields, where they're the
    field's own), or ⌘K "Undo". Covers renames, moves, deletes, request and environment changes,
    features, notes, to-dos and token sources.
    - Only the items an edit changed go back, so a token or cookie a send stored meanwhile stays.
    - What sends store isn't an undo step.
    - Up to 100 steps.
- **Current** (Requests view → Current work): feature groups for what you're working on. Each holds requests
  from any project, with notes and a git branch label. *Open all* opens a group as tabs, and ▶ runs
  it as a collection.
- **Request tabs:** each tab has its own response and send state.
  - Close with × or ⌘W / Ctrl+W, cycle with Ctrl+Tab, and drag to reorder.
  - Open tabs are restored on restart.
- **History** (Requests view → History): every send, searchable. Proxy-captured traffic appears here too.
  - An entry shows what was sent and what came back. You can reopen it, save it as a request, or
    copy it as cURL.
  - **Send again with one change:** re-send an entry with one header, query parameter or body field
    (JSON path, form field or multipart part) set or removed, or against another environment, and
    compare the two responses: status, time, changed headers, changed JSON fields and a body diff.
    Credentials History blanked are filled from the request as it is now. Re-sends are marked ↻.
  - On disk, credentials are removed:
    - credential headers;
    - passwords, tokens and API keys in URLs and bodies (secret-named JSON, form and query fields,
      bearer tokens, JWTs, key formats);
    - any value the app holds as a secret.

    This session's own entries keep everything until restart.
- **Requests as files in the repo:** **Project → Save / Load requests**, or *Keep request files in
  sync* in Project settings.
  - Writes one YAML file per request under `api-requests/` in the code folder, for review in git.
  - Secrets are left out.
  - A `git pull` that changes the files offers **Reload**.
- **Import from Postman:** **Import → Collection or environment file…** reads a v2.0 / v2.1 collection as a new
  project, or an environment (or globals) file into a project you pick.
  - It brings folders, headers, all body types (form-data with files, a file, GraphQL …), bearer, basic,
    API key, AWS Signature, Digest and NTLM auth, variables, scripts, redirect settings and descriptions (as a note).
  - OAuth 2.0 client credentials and password sign-in become a token source.
  - One environment is active at a time here, so an imported environment also gets the collection's own
    variables that it doesn't set.
  - Afterwards it lists **what was not imported** (such as saved example responses, or Hawk auth) and
    what to check, with the requests it is about. *Keep as a note* saves the list.
- **Import from Insomnia:** the same menu item reads Insomnia's v5 YAML and its older v4 export, with every
  collection in the file as a project of its own, or an environment file into a project you pick.
  - Sub-environments become environments, each with the base environment's variables too.
  - `{{ _.name }}` becomes `{{name}}`. The `uuid`, `now` and `faker` tags become `{{$…}}` values, and a `response`
    tag becomes an Extract rule on the request it reads from. Other tags are listed as not imported.
- **Import from Bruno:** **Import → Bruno collection folder…** reads a collection's folder, with `.bru` files or the
  YAML files of newer versions. A collection exported to one file, or an environment file, goes through
  **Collection or environment file…**.
  - It brings folders, environments, scripts, tests, asserts (as Assertions) and post-response variables (as Extract rules).
  - Secret values are not in Bruno's files, and `.env` files are not read. Both become empty secret variables to fill in.
- **In both:** variables and headers set on a folder are written into its requests, because folders here have none.
  The list of what was left out and what to check is the same as for Postman.
- **Setup as JSON:** **Project → Setup as JSON…** shows everything that can be set, for the app, a project or no project, as text in an
  editor. It suggests names and values, and lists what your edits would add, change and remove before anything happens. Passwords and
  secret values stay out of it. See [CONFIGURING.md](docs/CONFIGURING.md#setup-as-json-the-same-thing-inside-the-app).
- **Setup as a file:** **Project → Export as api-client.json…** writes the project's setup (no
  secret values) to commit or share. **Import → Requests from an api-client.json…** adds the requests
  you tick from any such file.
- **Back up everything:** **Project → Back up everything…** saves one file with all projects,
  features, notes, to-dos, token sources, settings, spec documents and test accounts. It can also hold the
  files requests use (`.proto` files with their imports, certificates), History, and secrets.
  - **Import → Restore from backup…** lets you pick which projects and parts to restore.
  - A same-named project can be kept beside the restored one or replaced.
  - Files missing on this computer are copied into the app's folder, and the restored requests point
    at the copies.
  - **Password protection:** give a password and the whole file is encrypted with AES-256-GCM, its key
    derived from the password with PBKDF2-SHA256 (600,000 rounds). That makes a backup with secrets
    safe to keep in cloud storage or email. Restoring asks for the password; a wrong one or a damaged
    file is refused before anything is restored.

### Editing
- **Code editor** for bodies, scripts and GraphQL:
  - syntax colouring, line numbers, bracket matching;
  - Tab / Shift+Tab indenting and auto-indent;
  - a wrap toggle;
  - **`{{` autocompletes variables** from the active environment.
- **Dynamic variables**, made when sending:
  - `{{$uuid}}`, `{{$timestamp}}`, `{{$isoNow+1d}}`, `{{$date-7d}}`;
  - `{{$randomInt:1:6}}`, `{{$randomEmail}}`, `{{$randomFullName}}`, `{{$randomAlphaNumeric:12}}` …

  Postman's `$guid` / `$isoTimestamp` names work too. The same expression gets the same value
  throughout one request. Type `{{$` for the list.
- **URL box:** variables are coloured, green when defined and red when not. Hovering shows the value
  (secrets masked) and what set it last.
- **Variable history:** every change to an environment variable, with when, the old → new value, and
  what made it:
  - *“3. POST /orders: extract order.id”*, a script's `vars.set()`, a capture, or an edit.
  - Shown under each environment (Environments page) and for all of them from ⌘K "Variable history".
  - Kept on this computer. Values of secret and credential-looking variables are never kept.
- **Bodies:** besides raw, JSON and URL-encoded form:
  - **multipart (form-data):** text parts and file parts, each with an optional content type;
  - **file:** a file sent as the raw body, its Content-Type guessed from the extension.
  - File paths inside the project's code folder are stored relative to it, so they work from a clone.
  - cURL import and export (`-F`, `--form-string`, `--data-binary @file`) and Code ▾ handle both.
- **Code ▾** (next to cURL) copies the request as JavaScript fetch or axios, Python requests, Java
  (Spring RestClient or java.net.http) or C# HttpClient, with variables resolved.
- **JUnit test…** (in Code ▾, or ⌘K "Java test") turns the request and its checks into a JUnit 5 test class, to copy or to save with
  the project's tests:
  - It sends the request with `java.net.http` (Java 11 or later). Assertions, `test(…)` and Postman's `pm.test(…)` become JUnit assertions,
    with Jackson 2 or 3 for the body. A check that can't be turned into Java is listed, and left as a `TODO` in the code.
  - Credentials never go into the code: the test reads them from environment variables, and says which one is missing. Other variables
    become constants with their value now, which an environment variable of the same name replaces, such as another `BASE_URL`.
  - The class goes into the package of the tests that are there, and never replaces a file.
  - Not included: snapshots, scripts before sending, certificates and proxies, and AWS, Digest or NTLM sign-in. The dialog says so when one applies.
- **Editor tabs:** Params, Headers, Body (raw / JSON / form / multipart / file), Auth (see below), and More:
  - Extract rules;
  - Assertions;
  - Options (timeout, redirects);
  - Pre-request and post-response **scripts**.
- **Auth** on a request, or in Project settings for every request that inherits it: bearer, basic, token source, and
  - **API key**, in a header or a URL parameter;
  - **AWS Signature** (version 4), with temporary credentials too. Region and service are read from
    `amazonaws.com` addresses when left empty;
  - **Digest** (MD5, SHA-256 and SHA-512-256) and **NTLM** (NTLMv2, also with Extended Protection over HTTPS). Their
    extra requests are listed in the response's timing.
  - AWS Signature also works for WebSocket and event streams; Digest and NTLM only for HTTP and GraphQL.
- **Scripts** are JavaScript run in a sandboxed worker with a 5 s limit. They can use:
  - `request` (editable before sending) and `response`;
  - `vars.get/set` (saved to the environment);
  - `test()` / `expect()`;
  - `ctx.crypto.hmac/sha`, `ctx.uuid`;
  - `ctx.setNextRequest()` (in the runner).

  Project-wide scripts run first. Scripts from Postman run as they are: `pm.test`, `pm.expect` (the common
  Chai checks), `pm.environment` / `variables` / `collectionVariables` / `globals` (all of them the active
  environment), `pm.request`, `pm.response`, `postman.setNextRequest` and `tests[…]`. Insomnia's `insomnia.*` and
  Bruno's `bru`, `req` and `res` work the same way. There is no network or
  library loading, so `pm.sendRequest`, `require()` and CryptoJS don't work.

### Protocols
Choose the protocol in the method dropdown.
- **GraphQL:** Query and Variables editors.
  - *Fetch schema* introspects the endpoint and shows an explorer.
  - *Use* on a root field writes a query skeleton with its variables.
  - GraphQL `errors` in a 200 response are flagged, and they fail the runner.
  - **Subscriptions:** when the query is a `subscription`, *Send* becomes *Subscribe*, and results
    arrive in a live, filterable log until you stop it. The Subscription tab picks WebSocket (the
    `graphql-transport-ws` and older `graphql-ws` protocols) or Server-Sent Events, a separate URL,
    and the connection parameters.
- **gRPC:** on the Method tab, load the methods and pick one. The message tab is a JSON editor with a
  template.
  - *Load from server* asks the server for its methods, with the request's metadata and auth. No `.proto`
    file is needed, but the server must have gRPC reflection turned on.
  - Or choose a `.proto` file, plus import paths.
  - Unary, server-, client- and bidi-streaming calls are supported.
  - Metadata comes from the Metadata tab and auth.
  - The address is `grpc://host:port`, or `grpcs://` for TLS with the environment's network settings.
  - gRPC status codes map to HTTP ones (NOT_FOUND → 404 …), so assertions and the runner work.
- **WebSocket:** *Connect* with the request's headers and auth. Send messages ({{variables}}
  resolved) and see both directions in a live, filterable log.
- **Server-Sent Events:** *Listen* streams events (name, data, id) into the log until you stop it.

### Responses
- **Viewer:** Pretty / Tree (collapsible JSON) / Raw / Preview views.
  - A **JSONPath filter** (`$.items[*].id`, `$..price`, `[?(@.price < 10)]`).
  - **Search** with match stepping, and a wrap toggle.
  - Images, HTML (sandboxed) and PDFs preview.
  - *Save…* writes any body, binary included. *Open ↗* opens it in its default app.
  - Very long bodies render their first 5,000 lines until you ask for all.
  - A response over 200 MB, also once unpacked, is refused with a message.
- **Redirects to another site** don't take credentials along: `Authorization`, API keys, tokens and other headers named
  like one are left out, and a warning lists them.
- Headers, a per-phase **Timing** waterfall (DNS, TCP, TLS, TTFB, download, per redirect) and
  **History** (diff against earlier runs).
- **Response-time trend:** each request remembers its last 300 response times, per environment.
  - A sparkline next to the response time shows the recent runs.
  - **▲ 2.8× slower than usual** appears when a send is markedly slower than the request's usual
    runs in that environment. That means at least 5 earlier runs, at least twice the median, above
    the 95th percentile, and 100 ms or more slower.
  - The History tab charts the last 100 runs with p50 and p95 lines, slow runs marked, and switches
    for this environment or all of them, plus Reset.
  - The collection runner marks slow requests in its Time column.
- **Trace:** a local OpenTelemetry receiver (status bar ◉, or the Trace tab), accepting OTLP/HTTP on
  4318 and gRPC on 4317. Requests from web pages are refused.
  - The app's spans for each request are drawn as a waterfall across services, with DB calls,
    outgoing HTTP, errors and slow spans marked. Click a span for its attributes and exception
    events.
  - Tasks started while the receiver runs get `OTEL_*` settings, so an OpenTelemetry agent exports
    here.
- **Snapshot:** save a response as the expected one. Later responses are compared field by field.
  - Ignore volatile fields by name (`createdAt`) or path (`$.items[*].id`, `$..traceId`), one click
    per difference.
  - A difference shows on the response and fails the collection runner. Snapshots travel with the
    repo request files.
- **Report:** a bug report as Markdown (copy, or save) or an HTML page. It holds:
  - the request and response, checks, timing;
  - matching server log lines and the trace;
  - a cURL to reproduce it.

  Credentials are redacted.
- **Logs:** each send carries `X-Request-Id` and W3C `traceparent`. The Logs tab shows the matching
  lines from the project's running tasks and log files, stack traces included.
- **Why did this fail? / Ask Claude** answers right on the response, from the request, response, spec check,
  timing, server logs, recent commits and the last good run. Below the response, the server log lines show
  Claude's notes on the ones that matter. See [Claude chat](#claude-chat).
  - **What Claude is sent:** **See what's sent** under each chat shows it, and lets you leave parts out. In
    **Settings → Privacy** you choose what is never included (request and response heads and
    bodies, spec check, warnings, timing, log lines, last good run, commits, commit author names; for
    Investigate, the page HTML, console logs, network calls and their bodies), and add extra instructions.
  - **Passwords, tokens, API keys and cookies are always removed** from everything that is sent:
    - credential headers;
    - secret-named fields in URLs, JSON, form bodies, YAML, log lines and HTML inputs (`password`,
      `token`, `api_key`, `client_secret` …);
    - bearer tokens, JWTs, private keys and well-known API key formats;
    - every value the app holds as a secret: auth, secret variables, cookies, test-account passwords
      and cached tokens. Values shorter than 4 characters are not matched this way.
- **Compare:** two requests side by side, or **the same request against two environments** (status,
  timing, changed headers, body diff).

### Claude chat
Claude runs on Amazon Bedrock in your company's own AWS account, never at Anthropic. It is off until you set it up.
- **Set it up:** open **Claude chat** in the left bar (or ⌘K → *Set up Claude chat*) and fill in:
  - an **AWS profile** from `~/.aws`, single sign-on included, whose role may use the model (`bedrock:InvokeModelWithResponseStream` and
    `bedrock:InvokeModel`, or `bedrock-mantle:CreateInference` for a `bedrock-mantle` address);
  - the **region**, such as `us-east-1`;
  - a **private Bedrock address**, if your AWS team has one: an interface endpoint (AWS PrivateLink) for Bedrock, such as
    `https://vpce-….bedrock-runtime.eu-west-1.vpce.amazonaws.com`, that your office network or VPN leads to.
    Left empty, the app uses Amazon's public address for the region;
  - a **company certificate file** (PEM), only where your company inspects web traffic with a certificate of its own;
  - the **model**, then **Check the connection** and **Turn on chat**.
- **Claude Code on Bedrock already?** *Fill in from Claude Code's settings* takes the AWS profile, region, private address, model and company
  certificate file (`NODE_EXTRA_CA_CERTS`) from `~/.claude/settings.json` (or `CLAUDE_CONFIG_DIR`). Look at them, then check the connection as above. Keys and tokens in that file are not taken
  over, the file isn't changed, and a company gateway's address can't be used.
- **Where it goes:** without a private address, what you ask about goes over the internet, encrypted, to Bedrock in your AWS account. The
  setup and the line under each question say so. With a private address it never does: before each question the app looks the address up,
  and sends nothing unless it is on a private network. With the VPN off it says so, and there is no other route it falls back on.
- **Folder and branch:** the last line of each chat names the code folder of the chat's project and the Git branch it is on, so chats about different
  worktrees are easy to tell apart. It follows when you switch branches, also in a terminal. Point at it for the full path. A Claude Code session shows the
  ones that were saved with it.
- **On a response:** *Why did this fail?* or *Ask Claude*, then ask on below the answer.
- **On CloudWatch logs:** *Ask Claude* gets the lines on screen. The lines its answer is about are highlighted, with its notes. This and
  the chat page work without a project too.
- **Review my changes:** on **Compare branches**, *Review changes* has Claude read what the branch changes. Its notes stand between the lines they are
  about, with a fix to copy where a few lines would do, and *Next note* goes through them. *Ask about this* opens a topic about one. *See what's sent*
  shows the lines first and lets you leave files out; lock files and other generated ones are never sent. The notes last until you close the app.
- **Why did this fail?** When a task on **Tasks & logs** fails, *Find out* has Claude read its output and the source files the output names, and say
  what is wrong. When it suggests a change, you see it line by line. *Apply* writes it to your files, *Apply and run this test* also runs the one test
  that failed (Maven and Gradle), and *Undo the change* puts the files back. Nothing changes before you press one of them.
- **Describe a request:** a project's ⋯ menu, the link on a new request, or ⌘K → *Describe a request*. Claude writes the method, address, headers and
  body from your API spec, and the app checks them against that spec. **Open as a request** adds it to the project, with a test for the
  expected status if you want one. Nothing is sent until you press Send. Claude gets the specs and the names of your variables, not their values;
  without a spec, also the addresses of the project's other requests.
- **Suggest tests:** on a response, Claude suggests checks worth running after each send, with a reason for each. The app tries them on the response
  you have, in the sandbox that scripts run in, and says which ones fail. Tick the ones to keep; **Add** puts them in the request's
  script after the response. Claude gets the request, the response, the operation from the spec and the checks there are, with credentials removed.
- **Is this ticket done?** In the third step on a ticket of the **Rally** page, *Check my branch* has Claude compare the acceptance criteria with what your
  branch changes: what is done, what can still go wrong, what is missing, each with the lines to look at. Only commits count. The open points can go on
  your to-do list, and Claude can write the title and description of the merge request, for you to change. Without a project open, choose the one that
  has the code. Rally is only read.
- <a id="meeting-notes"></a>**Meeting notes** (Work → **Meeting notes**, or *Summary and to-dos…* on a recording's transcript): Claude turns a transcript into a summary,
  decisions and to-dos, for you to check, change and save to your Obsidian vault. It works with or without a project.
  - Take a recording that was [written down](#speech-to-text) on the Audio page, open a transcript that Teams, Zoom or another program saved (`.vtt`, `.srt`, `.txt`,
    `.md`), or paste its text.
  - A transcript holds what other people said. Nothing is sent until you press **Write the notes**. *See what's sent* shows the exact text, and the × of a line
    leaves it out. Passwords, keys and tokens that the app recognizes are taken out first. The sound is never sent.
  - Each decision and to-do has the time it was said: press it to see the line, and on a recording press the line's time to listen from there. One marked
    *no source* names no line of the transcript, so check it with care. Untick what you don't want to keep.
  - **Save to the vault** makes a note in the folder you choose (*Meetings* at first), tagged `meeting`, with the to-dos as checkboxes. It never writes over another
    note, or over changes you made to this one, without asking. Your own to-dos can go on the app's to-do list too.
  - The notes last until you close the app, unless you save them.
- **Draft a QA test plan:** on a story or defect of the **Rally** page, Claude drafts one from the acceptance criteria and, when there is a branch for it, from
  what that changes. You read it, change it, and save it as a note in your Obsidian vault. It follows the app's own format, or a note of yours: a template
  (`{{id}}`, `{{name}}`, `{{url}}`, `{{branch}}`, `{{title}}`, `{{date}}` and `{{time}}` are filled in) or a plan you already have, of which only the shape is
  taken over. The folder, the way the note is named and the format are remembered. A note that is there is never replaced unless you press *Replace it*.
  Claude also lists what it wasn't sure about. Works without a project, then from the ticket alone.
- **Speak instead of typing:** the microphone button beside the message listens until you press **Done** (ten minutes at most), and the
  [Whisper you have installed](#speech-to-text) writes down what you said, in the language you spoke. The text goes into the message box, for you to
  look at and send. The first time, it finds your Whisper by itself; it is also under *Chat settings*, and it is the same one the Audio page uses.
  - No file is saved: the sound is only in memory, goes from there to your Whisper on this computer, and is then forgotten. Claude gets only the text you send.
    One exception is yours to avoid: whisper.cpp's `whisper-server` makes a temporary file itself when it was started with `--convert`, which isn't needed here.
  - **Encoded messages:** it also takes a message played as tones by *Text as sound* (or `audiomodem.py`) on another computer, at any of its speeds. Press the
    button, play the message, press **Done**: the decoded text, verified by its SHA-256, goes into the message box. This takes no Whisper.
    A message that can't be read is said to be unreadable; it isn't given to Whisper, which would make up words for it.
  - It stops listening when you leave the chat or cover it, and writes down what was said until then. **Cancel** forgets it.
- **Set things up by asking:** in a topic, say what you want, such as *add our Liquibase changelog* or *run the smoke test every weekday at 7*. Claude can add and change
  tasks, pipelines, schedules, database connections, queries, preflight checks, snapshot sets, changelogs, log sources, environments and API specs, of the topic's project or
  under **No project**.
  - You see each change first, with what it was and what it becomes, and the commands that would run on your computer. Untick what you don't want, or use *Edit first…* when it
    is one thing. Nothing changes before you press the button.
  - **Undo** takes it back and leaves what you changed since. It is there until you close the app.
  - Claude can't delete anything, and can't set or see passwords. A schedule can be turned off by asking.
  - For this, Claude is sent what the topic's project has set up, without passwords and with the names of your variables only. *See what's sent* shows it, and *Settings → What Claude is
    sent* leaves it out.
- **Run your tasks and pipelines:** ask for one by name, or for all with a tag, such as *run everything tagged smoke*. The card shows the commands and steps first.
  They run one after another, those of the topic's project or of no project. Claude then gets how each went and the last lines of its output, and can say what went wrong.
  - A service is done once it is ready, and runs on. **Stop** ends what is running and starts no more.
  - A script that asks for a password asks you, in the app. Claude never gets it.
- **You allow each step:** Claude can ask to send a request, search a log, look up log groups, look for files by name in the code folder, run a task or pipeline or change the setup. Nothing runs before you press the button,
  and requests to another server go without your sign-in.
- **Projects and topics:** the left bar's Claude view lists your projects, and under each its topics. Every topic is a conversation of its own.
  **+** beside a project starts one, and a topic can be renamed, moved to another project or deleted. A question on a response or a log becomes a topic of that
  project. **No project** holds the rest. The last 500 are kept, on this computer, without passwords and tokens.
- **Topics in separate tabs:** a new topic leaves the one you had open in a tab of its own. *Open in its own tab* does the same for the topic you are
  reading, and so does Ctrl- or ⌘-click, middle-click or right-click on one in the left bar. A plain click opens it in the Claude tab, or goes to its own tab.
  - Several can be answered at once. A tab shows when Claude is writing, and a dot when there is a new answer or Claude asks for a yes.
  - Drag a tab to the other side to see two topics beside each other. The tabs are there again after a restart; closing one keeps its topic.
- **Claude Code sessions** saved on this computer are listed below the projects, also while the chat is off. Find one by title or folder, read what
  was said with the steps in between, and use *Copy resume command* to go on with it in a terminal. They are read from `~/.claude/projects` (or
  `CLAUDE_CONFIG_DIR`), never changed, and nothing of them is sent. Claude Code deletes them after 30 days unless its `cleanupPeriodDays`
  setting says otherwise. Its format can change with its versions; what isn't recognised is left out.

### Knowledge: past Claude Code sessions
**Claude > Knowledge** keeps a copy of what you and Claude said in your Claude Code sessions and searches all of it, also after Claude Code has deleted them. It is off
until you press *Turn on*, and nothing of it is sent.
- **Search:** every word has to be in the same passage; if none has them all, those with some of them are shown. *deadlocks* also finds *deadlock*, `"in quotes"` finds the exact
  words, and the last word may be unfinished. Choose a folder or a time to narrow it. Click a passage to read the session from there.
- **What is kept:** your messages and Claude's answers, from every project on this computer. Commands, their output, pictures and subagents are left out.
  Passwords and tokens that the app recognises are taken out before anything is written. One written in an ordinary sentence can be missed, and one you save in the app later stays in what was kept before.
- **When:** at each start, when you open the page, and with *Update now*. Only sessions that changed are read again. A copy stays when Claude Code deletes or shortens its own file.
- **Settings…** turns it off, leaves out folders, and deletes everything. *Delete…* in a session deletes that copy for good. Claude Code's own files are only ever read.

### Claude Code setup
What [Claude Code](https://code.claude.com/docs) works with on this computer, to see and change: **Claude > Claude Code setup** in the left bar. It works without a project
too, and then shows what is yours in every project. *Project* chooses whose setup is shown with it.
- **Skills, slash commands and subagents:** yours, the project's and those from plugins. Turn a skill on or off, or let it start only when you type it; change when it is
  used, what it may do without asking and its instructions; copy one between you and the project; make a new one, also with [Claude's help](#claude-chat), which is the only button here that sends
  anything: what you write and what the form holds. A slash command can't be turned off, only deleted.
- **CLAUDE.md and rules:** which files Claude Code reads, and why one isn't read. They open in the editor.
- **Hooks and MCP servers:** add, change, delete, and turn a server off for one project or approve one from the project's `.mcp.json`. The whole command is shown before one is added or
  approved, because Claude Code then runs it on this computer. Keys and tokens stay hidden until you press *Show*.
- **Plugins** go on and off here. Installing, updating and removing them downloads or deletes what isn't the app's, so that stays with `/plugin` in Claude Code.
- **Permissions and settings files:** the rules from every file, and the files themselves.
- *Things to look at* lists what Claude Code would skip without a word: a second skill of the same name, a file that isn't valid, a server without a type.
- Everything is read from `~/.claude`, `~/.claude.json` (or `CLAUDE_CONFIG_DIR`) and the project's folder. A change to a settings file touches only that entry and has *Undo*; earlier texts of skills are in
  local history while that is on; deleted files go to the recycle bin. A file that changed since it was read isn't written over. What your organization's settings decide can't be changed here.
  Skills and CLAUDE.md files in folders inside the project aren't listed.

### Specs (OpenAPI / Swagger)
- **Attaching specs:**
  - Find them in the code folder, pick a file, or fetch from a URL (e.g. `/v3/api-docs`).
  - *Create requests…* builds requests from the operations.
- **Checking requests:**
  - Each request's **Spec** panel shows the operation's docs and checks the request before you send.
  - After a send, the response is checked too.
- **Check all requests:** validates every request in the project against its spec without sending.
  It also lists operations no request covers.
- **Compare with git…:** diffs the spec against any earlier commit and lists **breaking changes**:
  - removed operations, fields or success responses;
  - new required parameters or fields;
  - narrowed request types or enums;
  - changed response types.
- **Mock server:** serves the spec's examples on localhost.
  - The base path is kept.
  - Choose what each operation answers (any documented code, common errors, an empty body, a dropped
    connection or no answer), or force
    one per call with `X-Mock-Status` / `?__status=`.
  - Latency is adjustable.
  - *Use as "mock" environment* points `{{baseUrl}}` at it.
  - **Stateful:** a POST stores its body (with an id) and later GET, PUT, PATCH and DELETE on
    `…/{id}` read, replace, merge and remove it; the collection lists what's stored. *Reset data*
    clears it.
  - **Faults**, for testing retries and timeouts: fail a percentage of requests (500, 502, 503, 504,
    429, a dropped connection or no answer), fail the first N calls to each endpoint then succeed,
    and add random or occasional extra latency.
- **Fuzz from spec** (⌘K, a spec card, or a request's or folder's menu): sends each request as saved,
  then once per case with one thing made invalid or unusual: missing required fields, wrong types,
  values just past a limit, oversized and odd strings, malformed JSON, no or bad credentials.
  - Flags 5xx responses, invalid input that was accepted, operations that work without credentials,
    and responses that don't match the spec.
  - Nothing is kept: no History, cookies, extract rules or variables. DELETE requests are skipped
    unless you include them. Use a test environment.
  - Any case can be copied as cURL or saved as a request.

### Running and testing
- **Collection runner** (Project → Run collection, or ▶ on a folder or feature):
  - runs in order, with iterations or **CSV data rows** as variables;
  - delay between requests, and stop on first failure;
  - **breakpoints** (the dot beside a step), *Pause*, and *Step* mode: a paused run shows the next
    request and the variables, which you can edit before *Continue*, *Skip* or *Stop*. Request
    edits apply to that send only unless you tick *Save to the request*;
  - `setNextRequest` flows;
  - pass/fail from assertions, script tests, spec errors and HTTP status;
  - export as JSON or **JUnit XML**;
  - the same run from the command line, for CI: see [Running in CI](#running-in-ci).
- **Spring Boot Actuator** (Project → Spring Boot Actuator, or *Actuator* on a running task):
  - Health, with components.
  - Environment: every property with its source, overridden values marked.
  - Mappings: **Create requests**, a folder per controller with `{{baseUrl}}` and path variables.
  - Loggers: **change log levels live**, e.g. DEBUG on one package. **Reset all** puts back
    everything you changed.
- **Why it hangs** (in the left bar, under *Run*, or *Why does it hang?* on a running Java task): what a local Java service is stuck on.
  - It takes three thread dumps a few seconds apart, and the service goes on running. What is at the same place in all three is stuck.
  - It names deadlocks, locks and who holds them, an empty connection pool and who uses its connections, waits for a database or another
    service, request threads that are all taken, loops that keep a core busy, and memory that is almost full. Click a line of your code to open it.
  - **Virtual threads** (Java 21 and later) are listed too, those that wait at the same place on one line. It says when they can't start because all the
    threads that run them are taken. Java 25 also says who holds a lock that they wait for.
  - It lists every Java program on this computer, also ones it didn't start. This needs a JDK, which has `jcmd`; a JRE isn't enough.
  - For a service in Docker or on a server, give its Actuator address with `threaddump` allowed. Or open or paste a dump you already have.
  - **Have Claude explain it**, once Claude chat is set up, sends what is stuck and the stacks behind it, and shows first what that is.
- **Settings check** (in the left bar, under *Code*): what each setting of a program is in each environment, side by side.
  - It shows the default in the code, the value in `application.yml` or `.properties` and in the file of the profile, one in another settings file (`.env` too), and
    one in a database table that you name. It marks which one wins, in an order you can change.
  - It flags settings that are **missing** (the code has no default), **different**, or **not read by the code**. One that is *Meant to differ* can be left out from then on.
  - Java and Kotlin with Spring are understood best: `@Value`, `@ConfigurationProperties`, `@ConditionalOnProperty`, `getProperty`, profile groups and documents for a
    profile. In other code it finds settings whose whole name stands in quotes. A name that is put together as the code runs isn't found.
  - Passwords, keys, tokens and values that look like one are compared but never shown. Add names to hide. Values are kept only while the page is open.
  - Files and the database are only read. Variables set on a server, `spring.config.import` and a config server aren't seen.
- **Local AWS** (in the left bar, under *Run*): a stand-in for AWS on this computer, with the queues, topics, DynamoDB tables, S3 buckets, secrets
  and parameters your program needs, and test data in them. Your program can then start without an AWS account.
  - It runs [Floci](https://github.com/floci-io/floci) (one program file, no Docker), [moto](https://github.com/getmoto/moto) (with your Python), or uses a
    stand-in that runs already. **The app downloads neither**: you get the program yourself and choose it. *Check* shows its version and SHA-256.
  - *Start* creates your list with data from JSON files and folders; *Start again empty* forgets everything and creates it anew.
  - **Found in your code** lists names that the code and settings files use and that aren't on the list. Only names are read, never values.
  - **Use it for** chooses tasks. They start it when needed, and get its address and made-up keys in place of your AWS sign-in; they don't start without it.
    The older AWS library for Java (1.x) ignores the address, so the page warns about builds that have it. Scripts in pipelines don't get it.
  - The S3, SQS and DynamoDB pages can show what is in it, until you press *Back to AWS*.
  - The app asks only `127.0.0.1` for this, with made-up keys, so it never creates anything in the real AWS. Batch jobs and Lambda functions don't really run
    in it, and permissions aren't checked.
- **Load test** (⌘K → "load test"): N requests, or run for a duration, at a chosen concurrency.
  Reports p50/p90/p95/p99, throughput, status codes, and a histogram and timeline.
- **Database:** saved read-only Postgres queries, and **preflight checks**: rules that must pass before a task may start
  or restart (*at most 100 rows waiting*, *email is off*). The app never changes data
  in a database: every query runs in a read-only transaction that Postgres enforces and that is rolled back, on a
  database whose name and schema are checked first. A query that calls a function which could get around that, or one that
  can't be checked for it, is refused. Scripts can use [preflight checks and snapshots](#pipelines-tasks-and-snapshots) too.
  **Snapshots** save the rows of a set of queries before and after a job and show what was added, removed or changed,
  column by column. A query can also be compared with another one, such as an old version's table with the new one's.
  See [CONFIGURING.md](docs/CONFIGURING.md).
  - A check can look at **AWS Batch** too, with the sign-in of the AWS Batch page: the job queue is on, its compute environments can take jobs, and the newest
    version of the job has the number or the image tag you expect. AWS is only read. Your role needs `batch:DescribeJobQueues`, `batch:DescribeComputeEnvironments`
    and `batch:DescribeJobDefinitions`. When AWS can't be asked, the start is blocked. Each rule blocks or warns.
  - A **Preflight** step in a pipeline goes on only if the check isn't blocked; warnings are shown. Nobody can override it there.
- **Ask the database** (Database page, choose a connection; needs [Claude chat](#claude-chat) set up): write a question, and Claude writes the
  query. You see the SQL first and press **Run**, edit it, or save it with your other queries. It runs like any other query
  here, so it can't change data. Claude gets your question, the names and types of the tables and columns that the login can
  read, their keys and the labels of their enum types. It never gets rows. Postgres checks the query before you see it, and
  when it refuses it, its message goes back to Claude once. **See what's sent** shows the list.
- **Why is it slow?** (Database page, beside **Run** of a query, and under a query that Claude wrote): shows how Postgres runs the
  query, which step takes the most, and what to do about it: a table read from start to end for a few rows, a join or
  subquery that does so again and again, an index that finds too much, a condition that keeps an index from being used,
  a sort that didn't fit in memory, statistics that are out of date. Where an index might help, its `CREATE INDEX` is there to
  copy; the app can't create it. At first it only asks for the plan. **Run and measure** runs the query, for at most 30
  seconds and as read-only as **Run** is, for the real times and row counts. Nothing of it is sent to Claude.
- **SQL reports** (Database page → **Open .sql file…**): runs a `.sql` file you already have, read again at each run, without `psql`. It works without a project.
  - **Several queries in one file** each get a tab, named by a numbered comment before it (`-- #2: Late orders`), and see the same moment. If one of them isn't a
    query, none is run. Commands of `psql` that only change how it prints are skipped.
  - **Another environment's schema:** when the file names one schema and your connection uses another, a line says so, and your connection's is read
    instead unless you choose otherwise. The file isn't changed. A query typed into the page is run as written, with the same line and choice.
  - **Show as a report:** rows that only have a name become headings, and empty rows gaps. **Check the rows that start with** a text you choose, and values
    that aren't what you expect (0, or anything else) are marked and named above the table.
  - **Copy** pastes as a formatted table into an email or a document, and as columns into a spreadsheet. **Save as CSV…** keeps every column.
  - A query may take up to 15 minutes if you set that; it is 30 seconds at first.
- **Queries in code** (*Run query* above each Spring `@Query` in a Java file, or Database page → **Queries in code**): fill in a query's values and see
  its rows, or its SQL. It works without a project.
  - Queries that use **Java class names** are put into SQL by your project's own Hibernate, in a separate Java program that has no connection to a database. The
    project has to be compiled, and a JDK has to be on the computer. **Build the project** compiles it with your Maven or Gradle, which may download
    what it is missing; nothing is built until you press it. Queries with `nativeQuery = true` need neither.
  - Queries that **change data are never run**. You see the rows they would change, add or delete, with each new value beside the old one.
  - **Why is it slow?** and **Save as query** work as for other queries. The values you type aren't saved.
  - Named queries, and queries whose text is put together from something that can't be found in the code, can't be run. Kotlin files aren't read.
- **Liquibase** (Database page → **+ Changelog**, or ⌘K → "liquibase"): which changes have run on a Postgres database and which haven't.
  Choose the main changelog file and a connection, then **Check**. It reads XML, YAML, JSON, formatted SQL and Groovy changelogs with
  everything they include, and Liquibase's own table in the database, and lists every change as *Not run*, *Ran* (with when),
  *Runs again*, *Skipped* (with why: context, label or database) or *Not in files*. Click a change to read it. It never runs a
  change, and it doesn't recalculate checksums: a change edited after it ran shows as run.
  Groovy files are read, never run: changes made by a loop, a condition or your own code aren't listed, and a note names the lines.
- **Compare schemas** (Database page → **+ Comparison**, or ⌘K → "compare the schemas"): which tables, views, columns, indexes, constraints and enum types
  differ between two Postgres connections, such as test and preprod. The schemas can have different names. It reads only the structure, never rows, and changes nothing.
  - Choose a Liquibase changelog too, and each difference says why: *Liquibase explains it* (a change ran on one and not on the other, with when), *Edited after it
    ran* (it ran on both with different texts, by Liquibase's checksums), *Maybe explained* (a change might have made it, such as code in a `DO` block) or *No change explains it*, which may
    have been done by hand. Click a difference to read both sides in full and the change behind it.
  - An index or constraint that only has another name is listed apart. **Leave out** takes tables you don't want compared, such as `tmp_*`.
  - Functions, triggers, permissions (see below), sequences and the order of columns aren't compared. Partitions and Liquibase's own tables are left out.
- **Check permissions** (Database page → **+ Permissions check**, or ⌘K → "permissions"): what a role, such as your service's login, may do with each table,
  view and sequence, side by side for two to eight Postgres connections. What it lacks in one and has in another stands out. It reads only permissions, never
  rows, and changes nothing. The role can have another name in each database, and its password isn't needed.
  - A sequence that numbers a table's rows is also called missing where the role may insert into the table but not use the sequence, since inserts fail there.
  - Click a row to see why it matters and the `GRANT` that would fix it, to copy for whoever owns the table. The app never runs it.
  - Grants through other roles and to everyone count, and so do grants for single columns. A superuser sets no example for the other databases.
  - Partitions, functions, and the sequences of identity columns, which need no permission, are left out.
- **Without a project:** Tasks & logs, Project commands, AWS Batch, CloudWatch logs, S3 files, SQS queues, DynamoDB, Database, Record timeline, Spring Boot Actuator,
  Why it hangs, Settings check, Local AWS and Performance also work with **No project** chosen in the project menu at the top. What you add there is kept apart from every
  project's, saved and backed up like the rest. Project commands then come from a folder you choose, or in VS Code from the open one. A
  request still belongs to a project, so making one asks which. The project you had in front, or none, comes back on the next start.
- **Morning** (in the left bar, under *Work*): one page for the start of the day, for all your projects together.
  - **Failed:** AWS Batch jobs of the queue each project has chosen, GitLab pipelines of the default branch and your own, and your schedules, since 17:00 on the
    last working day (on a Monday, since Friday) or in the last 24 hours or 7 days. It says what it checked, and what it couldn't.
    A pipeline or schedule that has passed since moves down and doesn't count.
  - **Waiting for your review:** open merge requests in every project of your GitLab servers that name you as reviewer and that you haven't reviewed yet.
    One of a project you don't have here opens in your browser.
  - **Your stories:** what is yours in the current Rally iteration and isn't done, with blocked ones first. **To-do:** tick off, edit and add to-dos.
  - It opens by itself the first time you start the app each day. The menu at its top right turns that off, hides parts, and includes everyone's pipelines.
  - It only reads, and only from the services you have connected, while the page is shown.
  - **End of day** (the switch at its top, or ⌘K → "end of day"): what you did today, or on the last working day, as a summary for a standup.
    - It lists your commits on local branches (by the email address Git commits with), the merge requests you opened, your Rally stories, recorded runs of tasks and
      pipelines, and the to-dos you ticked off. Untick what doesn't belong, and add what the app can't know, such as a meeting. **Copy** takes the text.
    - **Write it with Claude** joins what belongs together into a few lines, only when you press it, and only from the ticked rows. *See what's sent* shows them.
    - Nothing is posted anywhere. An open merge request that only changed, and what only a schedule ran, start unticked. The summary is gone when the app closes.
- **Projects** (in the left bar, under *Work*): every project in one list, with its code folder, branch, tasks and latest run.
  - The branch comes with how many files are changed and how many commits are left to push or pull. Nothing is fetched: what is left to pull is as of your last fetch.
  - Open a row to start or stop its tasks, see its latest runs (pipelines, tasks that record their runs, and scheduled tasks) and what is scheduled next, or switch to it.
  - Filter by name, folder or branch, and order by last used, name or when it was added. Tasks, pipelines and logs of no project have a row of their own.
- **Dashboard** (in the left bar, under *Run*): what runs by itself, your pipelines, and panels of data, for each project and also without one.
  - **Schedule** (*+ Schedule*): run a task or a pipeline every few minutes, every day, on chosen days, or by a cron line, in the environment you
    choose. Each one can be turned off, or run now. Choose what happens when the last run is still going, and when to be told.
    - Schedules run only while the app or VS Code is open and the computer is awake. A run missed meanwhile starts once at the next opening, or is skipped, as you choose.
    - With the app and VS Code open on the same data, each run is started by only one of them. Pipelines run one at a time: another that is due waits.
    - Schedules in an imported project or a restored backup are off until you turn them on.
  - **Pipelines:** the last 10 results of each, with buttons to run or stop it.
  - **Alerts** (*+ Alert*, or *Tell me when one fails…* on the AWS Batch and GitLab pages): a notification when an AWS Batch job or a GitLab
    pipeline you watch fails. Choose a job queue and what job names begin with, or a GitLab project, branch and only your own pipelines.
    - It looks once a minute while the app or VS Code is open, and only reads. What had failed before you added the alert isn't told. What failed while
      the app was closed is told at the next start, as one message.
    - Clicking the notification opens the job with its log, or the pipeline. The status bar counts failures you haven't looked at.
    - When the AWS sign-in expires or GitLab no longer takes the token, you are told once that nothing is watched, and the status bar and the panel say so until it works
      again. After you sign in, failures from meanwhile are told. Pasted AWS credentials are gone when the app closes, so with those you sign in after each start; a profile doesn't need that.
    - Schedules are listed too, with a switch for whether a failed run is told.
    - With the app and VS Code open on the same data, each failure is told once. Notifications stay on this computer. macOS shows them only for a signed app: an
      unsigned one bounces in the Dock instead and keeps the message in its window.
    - Alerts in an imported project or a restored backup are off until you turn them on.
  - **Data panels** (*+ Panel*): a saved database query as a number, table, bar or line chart, read again as often as you choose while the page is shown,
    with values past a limit in red. Databases are only read. Or the flagged log lines, how the last sends of a folder's requests went, or a task's state.
  - **Arrange** moves panels by dragging and sets how wide each is.
- **Tasks & logs** (its icon in the left bar, or **Tools → Tasks & logs** there): start local services
  (Maven / Gradle / `java -jar` detected) with profile, JVM options and environment variables.
  - **Maven's settings.xml:** point to one in **Settings → Maven**, and every `mvn` / `./mvnw` in a task or in Project commands runs with it
    (`-s`), with or without a project. A task can name another. A command with its own `-s` keeps it, and Maven run by a script is not changed.
  - A task is ready when a log regex matches or a health URL answers, and sends wait for it.
  - Logs are live, searchable and level-filtered, with stack traces folded into their entry.
  - **Labels and tags:** give a task or pipeline a label that says what it is for, and tags such as `smoke`. Click a tag above the list to see only those.
    Claude can run one by its name, or all with a tag, [in a topic](#claude-chat) or [from Claude Code](#mcp-server-claude-code-claude-desktop-).
  - **Job result** (in a task's settings): a job can end with exit code 0 though some records failed. Say where its log has the totals and set a
    limit, such as *failed is at most 0*. A run over it is marked failed, also in pipelines, schedules and for Claude. *Pick from the log…* lists
    the numbers of the last run. A total that never comes fails the run too, unless you say it may be missing.
  - **What runs may reach…** (on a task or pipeline): starting a fake doesn't stop your code from calling the real service if one setting is missed. List
    the addresses a run may connect to, such as this computer and a test server, and choose the tasks, script steps and test steps it counts for. Anything
    else is refused, and the task's **Blocked** tab lists it with the setting it comes from. Needs no administrator rights and no change in your code.
    - **Java** (8 and later) is blocked from inside by a small add-on, which the app passes in `JAVA_TOOL_OPTIONS`: HTTP clients, JDBC, Kafka and the usual AWS clients.
      The Gradle daemon is off for such a run.
    - **Programs that follow the proxy variables**, such as curl, git, the AWS CLI, Python's `urllib` and PowerShell 7, get a proxy on this computer that refuses.
      It reads only the address. What is allowed still goes through a proxy you had set.
    - **Anything else can't be blocked.** Its connections are looked at about once a second. One to another address is reported, and stops the run unless you choose
      otherwise, but some data may have been sent by then, and a very short connection can be missed.
    - **What gets past the first two:** Java libraries with their own network code (AWS's CRT client, Netty's epoll), Windows PowerShell 5, and programs that ignore
      proxy settings. **What isn't seen at all:** UDP, such as HTTP/3 and DNS lookups, and programs in Docker, in WSL, on other computers, or that were already running.
    - A tunnel or proxy on this computer can lead to a real server: list the ports you need instead of *any*.
    - Maven and Gradle can't download anything then, unless you list their servers. A step that starts a task follows the task's setting. Requests and database steps are the app itself and aren't limited.
  - **Recorded runs** (*Record each run* in a task's settings, then the Runs tab): each run's settings, git commit, log and
    exit code are kept, with a database snapshot before and after it if you choose a set. Reopen a run later, see what it
    changed, or compare two runs: how they were started, how they ended, and the rows each left behind.
  - **Repeat with different options** (a task's Runs tab): run a job several times with other arguments, JVM options, Spring profiles or variables, one
    run after another, and see times, error lines and totals side by side. Choose a task that puts the data back before each run, and a snapshot set
    to check it: everything stops, with the changed rows, when a run would start from other rows than the first. A difference in time only counts when
    the times of the two options don't overlap.
  - **Pipelines** (*+ Pipeline*): steps you put in the order you like, run with one button. Each step can stop the pipeline when it fails.
    - **Shell script:** a `.sh` file with arguments, in bash, or Git Bash on Windows. `{{variables}}` come from the active environment.
      - Give it variables, one of your database connections (as `DB_…` and `PG…` variables; `psql` starts read-only), or values you type each
        time it runs, such as a password, which are never saved.
      - A script that tries to change data over one of your saved connections is ended there. Its settings say when its SQL would.
      - Its `PASS`, `WARN` and `FAIL` lines are counted. *More checks* sets which exit codes are only warnings, what its output must or must not say, and limits for its totals.
      - **Ask first:** a script that starts or stops work in AWS, such as submitting a Batch job, runs only after your yes, and *Before it runs* does the same for
        any other. Name the argument that makes it real, or a dry run (*Import scripts…* fills in ones such as `--yes` and `--dry-run`), and the pipeline
        does the dry run first, shows what it said, and waits. Schedules and Claude can't run such a script. Stopping the step doesn't end a job that was submitted: *Open the job* shows it.
    - **Import scripts…** makes a pipeline from `.sh` files you have, with a step for each. One that is run `before` and `after` something gets
      two steps, to put the job between. A step's settings list the arguments and variables its script takes.
      One that waits for something, or puts things back when it ends, gets no time limit.
    - **Tests:** Maven, Gradle or any test command. **Requests:** a folder of requests with their own tests.
    - **Database query:** a saved query, and what its result should be. The database is only read.
    - **Compare tables:** check that two tables, or two saved queries, have the same rows, such as what an old and a new version of a job wrote. You say which columns
      match the rows and which may differ. The result lists each value that isn't the same. The database is only read.
    - **Watch logs:** fail when an error is logged while other steps run, or wait until a line appears.
    - **Start a task:** a service, until it is ready, or a job, until it has ended.
    - **AWS Batch job:** wait for one to finish. Put it between a script's `before` and `after` steps. Press Run, start the job in AWS when the pipeline says so, and the
      `after` step runs by itself once the job has succeeded. If it fails, the pipeline stops with its exit code and reason. The app can't start or stop the job.
      - It waits for the newest job whose name begins with what you enter, started since the pipeline began, and follows its log.
      - It needs the sign-in of the *AWS Batch* page, which is checked before the first step runs. If that expires while it waits, sign in again and it goes on.
      - After its time limit (4 hours unless you change it), *Run from step* picks the same job up again.
    - A run shows each step's result, time and output. Start again from the step that failed, save a report, or look at the last 30 runs. *Pin* keeps one for good.
    - **Compare two runs:** a finished run says what changed since the run before: which steps, script checks, requests and tests newly fail or warn, which
      checks are no longer reported, and which got better. *Compare…* lists them and lets you choose another earlier run; *Save report* then includes it.
  - **Log sources**, to follow live and search where the logs live:
    - **Server (SSH):** files on a server, using your ssh keys, agent and `~/.ssh/config`, never a
      password. Follow runs `tail -F`. Search runs `grep` on the server, including rotated `.gz` files.
    - **Kubernetes:** a deployment, pod or label selector. Search fetches a time window.
    - **Docker:** a container. Search fetches a time window.
    - **File on this computer:** search takes `*` patterns and `.gz` files.
    - **Command:** any command's output (live filter only).
  - **Search logs:** text or regex, ignore case, context lines, and the time window. Search one source
    or all of them at once. Matches are highlighted, with line numbers and the file or pod.
  - **⧉ Pop out** opens a task's or source's logs in their own window, one window per source, so you
    can watch several servers side by side.
    - The window has the live log (filter, level, follow), Search, and Start / Follow / Stop.
    - Open windows come back after a restart. *Dock to main window* returns to the Tasks & logs page.
  - **Log watch** (Flagged tab): ERROR / FATAL lines, plus your own text or `/regex/` patterns, are
    flagged as they arrive.
    - A status-bar count and notifications.
    - Each response shows "⚠ N flagged log lines" that appeared while it ran, listed in its Logs tab.
  - **Errors by cause** (Errors tab, or in a recorded run): errors and stack traces are grouped by the exception behind
    them and the first line of your own code. Each group has its count, first and last time, and an example. With a pattern
    for record ids and a saved query, click an id to see that record's rows.
  - **Record timeline** (Project menu, or an id in the errors): enter a record's id to see its database rows and log
    lines together in time order, from the live logs or a recorded run.
  - A response's **Logs** tab has **Search server logs**: finds that request's `X-Request-Id` /
    trace id in every source over the last hour.

### Network and auth
- **Per-environment network settings:** extra CA file, skip verification, client certificate (PEM
  or PFX), HTTP proxy, and HTTP/2.
- **Token sources:** OAuth client-credentials, password grant, any login request, or a browser sign-in.
  - Browser sign-in is OAuth 2.0 authorization code with PKCE. It opens when you send a request that needs a token.
    Register the redirect URL shown (`http://localhost:8976/callback` unless you change it) with the sign-in service.
  - Collection runs and fuzzing ask you to sign in before they start. The command-line runner and MCP never open a browser.
  - Refresh tokens are used when there is one. They stay in memory, so you sign in again after a restart.
  - The token is fetched before sending, cached until it expires, and refetched after a 401.
  - The token chip decodes JWTs and warns before sending an expired token.
- **Cookies kept per site:** a cookie goes only to the site that set it, as in a browser: its host (or
  the subdomains its `Domain` names), its path, and `Secure` over https only.
  - Redirects are included: cookies set on the way are kept, and each hop gets its own site's.
  - **Project → Cookies…** lists them by site, to remove some or add your own. Session cookies stay
    until you remove them. A request's own `Cookie` header is sent instead of them.
  - Cookies saved before this had no site. When all the project's requests go to one host they move
    there; otherwise they're kept but not sent until you choose their site in that dialog.
- **Login URLs per environment** and a Session toolbar for logging in to the real site:
  - use its cookies and bearer token;
  - turn its captured calls into requests: **Capture → Network** lists every call the login window
    made (status, method, path, host, type, time, size), with a filter. Click a call (or Enter) to open
    it in the app: it's added to the project's *Captured* folder, or reopened if it's already there,
    and its tab shows the response the page got, marked *captured*. Send it to replay it from the
    app. *→ Requests* still adds several at once;
  - **a detail pane:** a single click on a call shows its request headers, payload, response headers
    and body beside the list. Double-click, Enter or *Open in app* opens it;
  - **Import HAR…** (or Import → HAR file) adds the calls from a `.har` saved in Chrome, Edge or
    Firefox DevTools (Network → Save all as HAR) to the same list, API calls only, for previewing,
    opening or saving as a flow;
  - **vs captured:** a request opened or saved from the capture keeps the response the page got.
    After you send it, or replay its flow, a *vs captured* tab shows the status and JSON field changes
    and a diff (key order ignored). The runner notes `≠ captured: 2 fields` beside such results;
  - captured requests work beyond the capture: the host becomes an environment variable
    (`{{baseUrl}}`, or an existing variable that matches), browser-only headers (cookies,
    `user-agent`, `sec-*` …) are dropped, and a captured bearer token becomes the request's auth with
    a secret `{{token}}` (or is dropped when the project already sends auth);
  - **Save as flow:** tick calls in the Network list (Shift for a range, or *Select all*) and save
    them, in order, as a folder that replays in the collection runner.
    - Values one response hands to a later request are linked: a token, a CSRF header, a user id, a
      new order's id. The earlier request gets an extract rule (`order.id → orderId`) and the later
      ones use `{{orderId}}` in their URL, headers, body or auth. Numbers stay numbers in JSON.
    - So a replay logs in again, creates new records and follows its own ids rather than the captured
      ones. Capturing the flow again reuses the same variable names;
    - Linked credentials (tokens, CSRF values) become secret variables: masked, and encrypted on disk.
    - **Checks** (on by default) are added per step from the captured responses: the status, the
      JSON shape, and fields that look stable compared exactly (`body.order.status === "OPEN"`).
      Ids, tokens, times and numbers are only checked by type, so a replay in the runner or the CLI is
      a regression test;
  - fill saved test accounts (passwords and TOTP secrets).
- **Intercepting proxy** (Project → Intercepting proxy): point an app, a phone or a JVM at it and
  every exchange is recorded (and added to History).
  - **Allow other devices** opens it to your network so phones can use it. It has no password, so anyone
    on the same network could use it and reach services listening only on this computer. The app
    warns while it's on (the status bar says *open to network*); use it only on networks you trust.
  - **Decrypt HTTPS** with a local CA. Export it, or download it on a device at
    `http://<address>:<port>/ca.crt`. The page shows the `keytool` / `NODE_EXTRA_CA_CERTS` steps.
  - **Breakpoints** pause matching requests to edit and forward, or drop.
  - Any exchange can be saved as a request or copied as cURL.
  - **Mock from traffic:** serve one host's recorded responses from a local mock, e.g. to stand in
    for a downstream service you can't run.
    - Ids in paths are generalised.
    - Each route answers with its latest response, or any other recorded status you pick.
- **Fake services** (Project menu): stand-ins for the services your code calls, each on its own port of this computer.
  - Responses come from an attached spec's examples, from your own samples, or from recorded traffic.
  - A **scenario** makes some of them slow or fail, for every route or one: a delay, an error status, an empty body, a
    dropped connection or no answer, for a share of calls or only the first ones. Switch scenarios while they run.
  - **Only when…** limits a scenario's line or a response to some requests, by a part of the address, a query parameter, a
    header, a body field or the body's text: customer 2 fails while everyone else succeeds. The request list says which applied.
- **Secrets:**
  - **What's encrypted:** tokens, passwords, cookies, secret variables, certificate passphrases,
    Session test-account passwords and TOTP secrets, and the proxy's CA key. They're encrypted on disk
    with the operating system's protection:
    - **Windows:** DPAPI, tied to your Windows login;
    - **macOS:** a key in the Keychain;
    - **Linux:** a key in the system keyring (GNOME Keyring / KWallet).
  - It's on by default (**Settings → Privacy → Secrets on disk**, or ⌘K "encrypt"). Turning it off
    or on rewrites the files at once. Data from older versions is encrypted the first time the app
    opens it.
  - Encrypted secrets only open for your user account on this computer. Copying the data folder to
    another computer or user doesn't carry them: they're cleared with a warning. Use **Back up
    everything** with secrets to move them.
  - Where no protection is available (Linux with no keyring running), secrets are stored as plain
    text, and Settings says so.
  - The data files are also readable by your user account only.
  - Secret values are masked on screen, redacted in History, and left out of exports unless you ask.
  - The command-line runner can't read encrypted secrets. Pass the ones a run needs with
    `--var name=value` or `AW_VAR_name`.

### MCP server (Claude Code, Claude Desktop …)

**Settings → MCP server** lets an MCP client use the app while it runs. It's off by default.

- **What a client can do:**
  - find projects, requests, environments and API operations (`list_projects`, `list_requests`,
    `get_request`, `list_environments`, `search`, `get_operation`);
  - send a saved request the way the app does: auth, token sources, variables, scripts, extract
    rules, assertions, spec check (`send_request`);
  - send an ad-hoc call in a project's context (`send_http`). It carries the project's auth, so it
    only goes to hosts the project's saved requests or URL variables already use (so does the URL
    of a request saved with `save_request`);
  - run a folder or feature (`run_collection`);
  - read History and the log lines of running tasks and log sources (`history`, `find_logs`);
  - list your tasks and pipelines with their labels, tags and state, and read their last output (`list_tasks`, `get_task`).
- **Who can connect:** the server listens on `127.0.0.1` only, and every call needs the token shown
  in Settings. Calls from a web page are refused: the Host and Origin are checked.
- **Hide credentials** (on by default): credential headers, the app's secret values, and passwords,
  tokens and keys in URLs and bodies are removed from everything a client sees.
- **Allow changes** (off by default) adds `save_request`, which creates or updates saved requests.
  Those edits can be undone with ⌘Z.
- **Allow running tasks** (off by default) adds `run_task`, which runs a task or pipeline by name, or all with a tag. The app doesn't
  ask you again, so leave it off unless your client asks before it uses a tool. A pipeline that asks for a password isn't run.
- **Setting it up:** Settings shows what to paste.
  - **Claude Code:** `claude mcp add --transport http api-workbench http://127.0.0.1:3920/mcp --header
    "Authorization: Bearer <token>"`.
  - **Claude Desktop:** `node <app folder>/bin/api-workbench-mcp.js` as a local MCP server in
    `claude_desktop_config.json`. This small bridge relays stdio to the running app, reading the
    address and token from `mcp.json` in the app's data folder, so no token goes in the client's
    config. The installed app runs the bridge itself, without Node (an AppImage needs Node for it).
- **Starting with it on:** `npm run start:mcp` (or `API_WORKBENCH_MCP=1 npm start`) switches it on
  as the Settings checkbox would, and it stays on.
- The token is encrypted with your other secrets, and **New token** cuts off clients set up with the
  old one. The server isn't something an `api-client.json` can switch on.

### Workspace
- **IDE layout:** everything opens as a tab, beside or behind your requests.
  - The **icons on the left** choose what the sidebar shows. Each is a group of pages, such as Run for tasks and logs,
    pipelines and project commands. Click the open one again, or press Ctrl+B / ⌘B, to hide the sidebar.
    A number on an icon counts changed files or new flagged log lines.
  - **Menus:** File, Edit, Selection, View, Go, Run, Terminal and Help, with VS Code's names and shortcuts: at the top of
    the screen on macOS, in the window on Windows and Linux. What can't be used right now is grey. Help → Keyboard
    Shortcuts Reference lists the keys, and Ctrl+Shift+P / ⌘⇧P finds every command by name. Two keys differ from VS Code:
    Ctrl+K / ⌘K is this app's search, so there are no two-step shortcuts, and Ctrl+\ / ⌘\ opens the right side panel.
    - *File:* new text files that have no name until you save them, any file or folder of the computer (a folder becomes
      a project), recent ones, Save As, Save All, Auto Save (a second after the last edit), Revert and Reopen Closed Tab.
    - *Edit and Selection:* comments, copying and moving lines, more than one cursor, growing the selection step by step,
      and **Replace in Files**, which asks first and leaves each file's earlier text in its local history.
    - *View:* Zen Mode (the file alone on the whole screen, Esc twice to leave), Full Screen, zoom, word wrap, the status bar and the sides.
    - *Go:* Back and Forward through the places you were, the last edit, a line, a bracket, or a symbol of the open file
      (its classes, functions and headings; `@` in the Ctrl+P / ⌘P box does the same).
    - *Run and Terminal:* the open file with its own program (Node, Python, Go, Java and others), the selected text, and this project's tasks.
  - **Tabs** hold requests and pages alike. Drag to reorder them, middle-click to close, right-click for more.
  - **Tab history:** the clock at the end of the tabs, Go → Tab History… or Ctrl+Alt+H (⌃⌥H) lists the tabs you had in front,
    newest first, open or closed. Type to narrow it, and Enter goes to one. It keeps the last 100, also after a restart, and
    Reopen Closed Tab uses it too. **Clear** empties it.
  - **Up to six sides:** drag a tab to the right part of a side to open a new one after it, or use the button at the end of
    the tabs, which also moves a tab to a side you have. Drag a divider to resize, and double-click one to make all sides
    equally wide. Ctrl+1 to Ctrl+6 (⌘1 to ⌘6) go to a side. When they don't all fit, the area scrolls sideways. Each page is
    open once. Requests can be side by side; those you aren't in are pictures that come alive when you click them.
  - **Windows of their own:** drag a tab out of the window, or right-click it → Move to its own window, and put it on another
    screen. More tabs can be dragged into that window, and any tab back. Sending, unsaved text and live logs go on as before.
    Closing such a window moves its tabs back to the main one; after a restart the windows are where they were. A request in
    a window you aren't in is a picture until you click it. The VS Code page loads again when it moves, and VS Code's
    own extension has no such windows: there, VS Code moves its editors itself.
  - The **bottom panel** (Ctrl+J / ⌘J) has the terminal, live logs, recorded runs, the requests sent, and the app's
    messages.
  - Open tabs, sides, sidebar view and panel come back when the app restarts.
- **Layout:** side-by-side or stacked request and response.
  - A resizable side panel with Spec, Git, Notes and Tools. Tools (JWT, Base64, JSON, Diff, Hash,
    Timestamp, Regex, XML …) can pop out into their own window.
    Their history keeps no credentials: JWT, Base64 and Hash keep only a short label, and the others'
    text has passwords, tokens, keys and JWTs blanked.
  - **Diff** compares two texts (pasted, opened from files, or two responses sent with *Send to
    Diff*) or two folders.
    - Side by side or unified, with line numbers and the changed words marked.
    - Unchanged stretches fold away. ↑ / ↓ (or Alt+↑ / Alt+↓) jump between changes.
    - It can ignore whitespace, case, and JSON key order. JSON and XML are pretty-printed first.
    - JSON also gets a list of changed fields by path (`$.items[2].price: 10 → 12`).
    - *Copy patch* gives a `diff -u` patch.
    - Large inputs stay fast: 60,000 lines take milliseconds.
  - The other tools:
    - **JSON:** shows the line and column of a syntax error, sorts keys, and runs JSONPath queries.
    - **JWT:** says whether the token is valid or expired, with the time claims and key fields.
    - **URL:** splits a URL into its parts and query parameters.
    - **Hash:** HMAC with a key, and Base64 output.
    - **Regex:** a replace preview, and a table of every match with its groups.
    - **Base64:** a URL-safe (base64url) option.
  - A status bar shows the branch, environment, tasks, proxy, a recording under way and notifications.
- **Files** (its icon in the left bar): the project's code folder as a tree, with the files git ignores greyed and changed
  ones marked. Right-click to create, rename or move, delete (to the trash), search in a folder, open a terminal there or
  see a file's Git history. The tree follows the worktree or clone the project is in.
  - **Recent files,** below the tree: the last 50 files you had open, newest first, from any folder and also without a project.
    Click one to open it again. The list is still there after a restart; *File → Open Recent* has the first 12.
  - **Files open as tabs** beside requests and pages, on either side, in an editor with colours for the usual languages,
    find and replace (Ctrl/⌘+F), folding, several carets, word completion and undo. One click opens a file in a tab the
    next one reuses; double-click or edit it to keep the tab. Images are shown too.
  - **Save** with Ctrl/⌘+S. Line ends and byte order marks stay as they were. Unsaved text survives closing the app.
  - Files changed by another program are read again. If you were editing one, you choose: compare, take the disk's
    version, or save yours over it.
  - **Open by name:** Ctrl/⌘+P, then part of the name or path; `Order.java:42` goes to line 42.
  - **Search in files:** Ctrl/⌘+Shift+F, as you type, with case, whole words, regular expressions, and folders or names to
    include and leave out. An index in the background keeps this fast in large projects; it leaves out what git ignores.
  - **Auto-scroll** (F8) works here as it does in diffs.
- **Markdown history** (under *Code* in the left bar, or ⌘K → *Markdown history*): every Markdown file (`.md`, `.markdown`) you opened, from any folder, in the app,
  on its VS Code page or in VS Code with the extension, and when. Works without a project, and nothing drops off the list by itself.
  - **By day** lists each day's files with the times you opened them. **By file** lists each file once, with the last time and how often. Filter by name or folder.
  - Click a file to open it again. A renamed file is followed if you rename it in the app or VS Code; one that is no longer on disk stays listed and says so.
  - The × takes a file off the list and **Clear…** empties it. The files themselves stay.
  - Dates start with the first version that has this page. Files still in *Recent files* then are listed under *Earlier*, without a date. Not listed: files that
    VS Code shows only as a preview, without their text.
- **Local history** (right-click a file, a file's ••• menu, or ⌘K → *Local history*): earlier versions of a file, without Git.
  - Each save here makes a version, and so does each change another program makes while the project is open. Quick saves
    within 10 seconds count as one. The text a file had before its first save here is kept too.
  - Compare a version with the file as it is now, or see what that version changed, unified or side by side, with F7 and auto-scroll (F8).
  - **Restore** makes the file that version again. What was there before becomes a version, so it can be undone.
  - **All files** lists every file of the project that has versions, deleted ones too, which can be brought back.
  - Kept for 30 days (Settings → Files: 7 days to a year, or off), at most 100 versions of a file and 300 MB in all.
  - Left out: files over 2 MB, binary files, files that usually hold secrets (`.env`, keys, certificates), and a change to more than
    200 files at once, such as switching branches. Files Git ignores get versions only when they are saved here.
- **Markdown files** open in the same editor, with three views to choose from:
  - **Live:** headings, lists, links, pictures, callouts and tables look as they will, and the Markdown shows where the caret
    is. The file changes only where you type.
  - **Source:** the plain text. **Reading:** the finished page; Ctrl/⌘+E goes there and back. Checkboxes work in all but Source.
  - **Tables** are edited in place: Tab and Enter go from cell to cell and add a row at the end. Right-click a cell to add, move
    or delete rows and columns, align or sort. **⋯ → Insert table** makes a new one.
  - **Links:** `[[Note]]`, `[[Note#Heading|text]]` and ordinary relative links. Typing `[[` suggests the project's files, and a
    click on a link to a file that doesn't exist offers to create it. In Live, Ctrl/⌘+click follows the link the caret is in.
  - **Linked from** at the bottom lists the lines in other files that link here.
  - Pictures from the web are shown as links, so opening a file never contacts another computer. HTML in a file is shown as
    text. Renaming a file doesn't change the links to it.
- **Obsidian vault** (Work → **Obsidian vault**, or ⌘K → "vault"): connect the folder of an [Obsidian](https://obsidian.md) vault, then read, search and edit
  its notes. It works with or without a project, and more than one vault can be connected.
  - The page lists the vaults Obsidian knows on this computer, or choose a folder. The app uses the files as they are: Obsidian needs no plugin and
    doesn't have to be open, and nothing is sent anywhere.
  - The sidebar has the vault's folders, its tags, and a search in names and text; `#tag` finds the notes with that tag or one nested in it. **Today's daily
    note** opens it, or makes it with the folder, name and template set in Obsidian. A new note goes where Obsidian's own setting says.
  - Notes open in the Markdown editor, with their properties at the top. If a note changes in Obsidian while you are editing it here, nothing is
    overwritten until you choose which version to keep. **Open in Obsidian** shows a note there.
  - **SQL in notes:** a <code>```sql</code> block gets a **Run** button. Choose one of your **Database** connections for the note, and the rows show below the block,
    the first 200. Nothing runs until you press Run, and it can only read, like on the Database page. The rows aren't saved in the note unless you press
    **Put in the note as a table**.
  - **Dataview queries:** a <code>```dataview</code> block shows its result, without the Dataview plugin: `TABLE`, `LIST`, `TASK` and `CALENDAR` with `FROM`, `WHERE`,
    `SORT`, `GROUP BY`, `FLATTEN` and `LIMIT`, its functions, and `` `= this.due` `` within a sentence. Results follow the vault's files as they change. **Edit
    query** shows the block's text; a click on a task opens its note at that line. If the vault has Dataview's settings, its date formats and column names are used.
    The app only reads: a task is ticked in its own note. `dataviewjs` blocks are JavaScript, so they are shown as text and never run. `FROM csv(…)` isn't there yet.
  - Obsidian's own `query` blocks are shown as text. Renaming a note here doesn't change the links to it; renaming it in Obsidian does.
- **Git page** (the source control icon → **Graph**, or Ctrl+Shift+G): the project's repository, with your own git, its
  config, hooks and sign-ins.
  - **Graph** of every branch, tag and commit, with search, one file's history, and a commit's files and diffs.
  - **Staging** by file, by hunk, or by the lines you click (Shift+click for a range); unified or
    side-by-side diffs; commit and amend.
  - **Discard** can be undone from the notification. New files go to the trash.
  - **Branches:** create, switch (double-click), rename, delete, merge, rebase. **Commits** (right-click):
    branch, tag, cherry-pick, revert, reset.
  - **Fetch, pull** (as configured, fast-forward, merge or rebase) and **push**. A push always goes to the
    branch of the same name. Force push refuses to overwrite commits you haven't fetched.
  - **Conflicts:** take either side, or edit the file and mark it as resolved, then continue or abort.
  - **Stashes:** save, apply, delete.
  - **Compare branches** (its own icon, or a branch's or worktree's menu): the files, diffs and commits between any two
    branches or tags, also ones that only another clone has (nothing is fetched). Either what one changed since the two
    split, as in a pull request, or everything that differs; spaces can be ignored. Alt+↑ / Alt+↓ go from file to file.
    Uncommitted changes aren't part of it. **Save as Markdown…** writes the files, commits and, if you like, every diff to a
    document and opens it in the editor. Without a project open, choose the project or the folder that has the code.
    - **Test coverage** (Java and other JVM code with Maven or Gradle): which of the changed lines no test runs, read from the JaCoCo reports in the build
      folders. Each such line says so, lines with several ways through say how many are tested, and *Next untested line* goes through them.
    - *Run the tests with coverage…* shows the command first and remembers it. A build without JaCoCo needs no change: the command brings it along, and your
      build tool downloads it. A file that was written after the tests ran, or has edits that aren't committed, is named and not counted.
  - **Story changes** (its own icon): what changed for each story or branch, in one place, and how much of it you have read. It counts
    commits and what isn't committed yet, compared with the main branch. A ticket ID in a branch's name makes it that story's.
    - **Files in reading order:** database, security and logic first. Tests, changes that are only spaces, and generated files are
      folded away and not counted; deleted tests are pointed out.
    - **Tick a file** once you have read it. If it changes again the tick clears, and the page shows only what's new since then.
      Ticks and the text you read stay on this computer (*Stored data* shows and deletes them); a secret file's text is never kept.
    - **Claude** stands by files that a saved Claude Code session on this computer edited, with the session's title. Edits made by a
      shell command, and sessions Claude Code has deleted (after 30 days, unless you set it otherwise), can't be seen.
    - **Epics:** make one, tag stories and branches to it, and see how much of all of it is read, what changed since, and which files
      more than one of its stories changes. If Rally is connected, a story's parent there is offered as its epic. Epics are saved in
      the app and in full backups; Rally and the repository are only read.
  - **Release check** (in the *Code* group, or *In a release?* on a story in *Story changes*): is all of a story in a release branch? Type
    the story's number, or a branch, and choose the release.
    - It finds the story's commits by the number in their message, in merges and on its branches, also after the branch was deleted. For each it says
      whether the release has it: as the same commit, cherry-picked, cherry-picked with changes (click it to see which lines), squashed or
      picked with others in one commit, undone again, or missing. A commit whose lines are there already counts as there (needs Git 2.40).
    - For the missing ones it lists the Liquibase changesets and SQL files they bring and the settings they add or read, compared with the
      release. A setting that no settings file has a value for is pointed out. Secret values are compared, but never shown.
    - *Copy the cherry-pick command* gives the missing commits, the oldest first; the app doesn't run it. Only *Fetch* uses the network.
    - *Options…* sets which branches are releases and more settings files; `project.releaseCheck` in `api-client.json` does too. Works without a project.
  - **Reading a diff:** a file opens at its first change. F7 / Shift+F7 (or the arrows) go from change to change and on
    into the next file. **Auto-scroll** (F8) scrolls by itself at the speed you set, in lines per second, and carries on
    with the next file; scrolling, clicking in the text or pressing a key pauses it.
  - **Worktrees and clones:** every worktree of the repository and other clones of it, with branch, uncommitted
    files and commits ahead or behind. Click one to move the project there: its code folder and the files it names
    inside it (bodies, .proto files, certificates, specs, task folders) follow, and so do request files kept in sync.
    - Create a worktree on a new branch, or from a branch's menu; make another clone; lock, unlock and remove.
      Removing a worktree puts its uncommitted files in a stash first. Files git ignores are deleted.
    - Clones are found by their remote, in the folder around the repository (two levels), where your other projects
      are, and in folders you add (**⋯ → Look for clones in a folder**).
    - With more than one copy, the status bar, terminal tabs, running tasks and request tabs say which one they are in.
      A task keeps running where it was started.
  - The changed files, commit message and branches are in the sidebar's source control view, or on the page while the
    sidebar shows something else.
  - Changes made outside the app show up within a few seconds.
- **Git panel:** the current branch, switching and creating branches, and a request's history (the
  files that define the endpoint and the commits that changed them).
- **VS Code page** (Code in the left bar): a full VS Code editor on a page of its own, for using VS Code plugins. Off until you turn it on.
  - The editor is [VSCodium](https://github.com/VSCodium/vscodium), VS Code without Microsoft's additions. Turning it on downloads it
    from GitHub (about 100 MB) and checks it against the checksum in the app. It runs on Windows, macOS and Linux.
  - Plugins come from the [Open VSX](https://open-vsx.org) store (**Plugins… → From the Open VSX store**) or from a `.vsix` file.
    Microsoft allows its own store only in its own products, so some plugins aren't there, such as Pylance and GitHub Copilot.
  - **A plugin is a program that runs as you.** It can use the network and read your files, including this app's data. VS Code asks
    before it installs the first plugin of a publisher, and before it lets plugins loose on a folder ("Do you trust the authors?").
  - The editor sends no telemetry, looks for no updates, and contacts the store only when you look for plugins (a plugin's description there can load pictures from other
    sites). Plugins can go online by themselves.
  - It opens the project's code folder, or the last folder without a project; **Open folder…** opens another. **Open in VS Code** in a file's
    menu opens that file there. The app's light or dark theme is used until you choose one in VS Code.
  - It stops when you close its tab or press **Stop**. Settings → VS Code page → **Remove…** deletes the editor, its plugins and their data.
- **Project commands** (the terminal icon): the shell commands, SQL queries and HTTP endpoints a project keeps in `.vscode/commands.json`,
  `sql-commands.json` and `endpoints.json`, anywhere below its folder, as cards grouped by category, with a search. Projects get a
  heading when there is more than one.
  - Click a card to see all of it. **Nothing runs by itself:** Run is a button there and in the right-click menu.
  - **Commands** run in the folder of their own project, in a terminal tab kept for it, with their own `shell` if they name one. Running
    one also copies it.
  - **SQL** runs on the Database page, so it can only read. `psql … -c "…"` works as well as a plain query. Commands of psql itself,
    other than `\dt`, can only be copied.
  - **Endpoints** open as a request, or are copied as curl. The token is never in the file or the copy: it stays `$AUTH_TOKEN`, which is
    `{{AUTH_TOKEN}}` in a request.
  - **Swagger** shows the operations of your running services, by tag. **Refresh from running service** asks the Spring services found by
    their `application.properties` or `.yml` for their API documents; when there is none it asks for an address (also under **⋯**).
    An operation opens as a request, copies as curl, or shows in the Swagger viewer. What was read last stays when a service is down.
  - **+ Add command**, **+ Add query**, **⋯ → Add an endpoint**, Edit and Delete (right-click a card) change one entry and leave the rest
    of the file as it was, comments included. If the file changed in the meantime,
    nothing is written.

  ```json
  [{ "name": "Build", "command": "./gradlew build", "description": "With tests", "category": "Build", "shell": "bash" }]
  [{ "name": "Create order", "url": "/orders", "method": "POST", "category": "Orders", "scope": "orders.write",
     "headers": { "Content-Type": "application/json" }, "payload": "{ \"total\": 100 }" }]
  ```
- **Swagger viewer** (the book icon): reads a Swagger 2 or OpenAPI 3 document as pages. Open a file, an address such as a running
  service's `/v3/api-docs`, or one of the project's API specs. A JSON or YAML file in the editor opens there from its ⋯ menu.
  - The sidebar lists operations by tag, and schemas, with a filter. Each opens to its parameters, fields, responses, sign-in and an
    example. The page scrolls by itself like a file does.
  - **Open as request** makes a request in the project, or opens the one it already has. Nothing is sent until you press Send.
  - A document opened here stays out of the project until **⋯ → Add to** the project, which also checks its requests against it.
- **Left bar:** seven groups: Requests, Code, Run, Data, Work, Claude and More. A group's icon opens the page you were on last in it, and the
  sidebar lists its pages by name.
  - **Pin** a page you use a lot, with the pin on its row: it gets an icon of its own below the groups. Drag pinned icons to reorder them.
  - Right-click a page to pin, hide or move it, or drag it within its group. **Settings → Left bar** chooses which pages are shown.
    Hidden ones still open with Ctrl/⌘+K.
- **To-do list** (its own icon on the left): one list for all projects. Type a to-do and press Enter.
  - **Rally tickets:** IDs you type with it, such as US1234, DE1234 or TA1234, become tags. Click the text to edit it and its
    tickets. Click a tag to see only that ticket's to-dos; a to-do you add then gets the tag too.
  - Filter by words or ticket, move to-dos up and down, tick them off. Deleting can be undone from the notification.
  - To-dos stay on this computer. Only a full backup includes them; they are never sent to Rally.
- **Notes:** Markdown notes per project or global.
  - **Tags:** add them in the Tags field, comma separated. Filter with the tag bar, or type `#tag` in
    the search box.
  - **⧉ Pop out** moves Notes into their own window. It reopens on restart if it was open when you
    quit. *Dock to main window* brings Notes back into the side panel.
- **Terminal** (Ctrl+\`): real shells, so prompts, colours, Tab completion, `vim`, `top` and password questions work.
  They start in the project's code folder with the active environment's variables set.
  - **Tabs** (+ or Ctrl+Shift+T) and **splits** (Ctrl+Shift+5), up to 4 shells side by side; drag the line between them. Everything goes on
    running in the background. Switch tabs with Alt+1…9 or Ctrl+PageUp/PageDown, and shells in a split with Alt+←/→ (not on macOS).
  - A tab is named after its folder, copy and branch, and follows `cd`. Double-click it to rename it. A dot marks a running command, or
    new output in a background tab.
  - Ctrl+click (⌘+click) opens a web address, or a path such as `src/Order.java:42` in the editor.
  - **Find** with Ctrl/⌘+F. Copy and paste with Ctrl+Shift+C and V, right-click, or ⌘C and ⌘V. On Windows Ctrl+C copies when text is selected, and
    Ctrl+V pastes. The other Ctrl keys, such as Ctrl+R and Ctrl+W, are the shell's while it has the keyboard.
  - Tabs, splits and folders are restored on restart, with new shells. Variables are read when a shell starts: after changing the environment,
    use *Start the shell again* in its menu (right-click).
  - `npm install` brings what it needs for Windows and macOS. On Linux one package (`node-pty`) is compiled then, which needs Python, make and a C++
    compiler; without them only the terminal is missing.
- **⌘K / Ctrl+K, or Shift twice:** search everywhere. Requests, every spec operation, the project's files by name, actions, and
  **every setting and page**, so the whole app can be driven from the keyboard.
  - Settings show their current state (on / off, current theme, zoom %). Enter flips a toggle and
    keeps the palette open, so you can change several in a row.
  - It covers:
    - theme, zoom, layout, side panel, Session toolbar, editor wrap;
    - setting up Claude chat, and each section of what it is sent;
    - the trace receiver and proxy options;
    - the selected project's correlation headers and log watch;
    - the active environment's TLS verification and HTTP/2;
    - the open request's redirects.
  - Every page, sidebar view, side-panel tab and tool can be opened from it.
  - Type `>` first, or press ⌘⇧P / Ctrl+Shift+P, to see only actions, settings and pages. `>` alone
    lists them all.
- **Keyboard and screen readers:**
  - The sidebar is an ARIA tree: arrows move and expand, Enter opens, F2 renames, Delete deletes,
    and Shift+F10 opens the menu.
  - Focus outlines are always visible.
  - Icon-only buttons are labelled.
- **Rally** (its icon in the left bar, or ⌘K → *Rally*): an iteration's stories, defects and tasks, next to your code. The app only reads:
  nothing in Rally is ever changed.
  - **Connect** with an API key (Rally: your picture → *API Keys*; *Read Only* is enough), then choose the workspace and team. The key goes to
    that address and nowhere else; the page never gets it.
  - **The list** has what is assigned to you, or the whole team's work, in one iteration or everything not accepted yet. Type an ID and press
    Enter to open any ticket.
  - **A ticket** shows its description, acceptance criteria, tasks with hours, defects and discussion, and **Your code**: branches and commits in the project's
    repository that name it.
  - **From here to the merge request:** four steps across a ticket's page, which you can take in any order.
    1. **Branch:** makes one, such as `feature/US1042-refund-reasons`, from the main branch as it is on the server, and switches to it. Or use one you have.
    2. **Tests:** runs a command or one of the project's pipelines and lists the tests that failed. The result is for the commit it ran on, and
       the step says so when the branch has changed since. With a coverage report, it also lists the changed lines that have no test. *Ask Claude why* opens a topic with the output, without passwords and tokens.
    3. **Acceptance criteria:** Claude holds them against the branch ([Is this ticket done?](#claude-chat)).
    4. **Merge request:** a title and description, written by Claude or started from your commits, and what is still open before you ask for a review.
       *Push and open in GitLab* pushes the branch and opens GitLab's own page in your browser with all of it filled in; you press *Create* there. A
       description that is too long for a link is copied, to paste. Then the step shows the merge request's pipeline and whether it can be merged.
  - **QA test plan:** Claude drafts one, for you to check and save in your Obsidian vault ([Draft a QA test plan](#claude-chat)).
  - **Customize** (on a ticket) chooses what its page shows: tick or untick the fields at the top and the sections, move them with the arrows or by
    dragging, and put a section in the other column. *Add a field from Rally* lists your workspace's other fields, its custom ones too, as Rally names
    them. A field with formatted text becomes a section. The page follows at once. The choices hold for every story, defect and task, stay
    on this computer, and go when Rally is removed from the app; *Reset* brings the usual page back.
  - **To-dos** tagged with a ticket are listed on it, and can be added there. In the to-do list, the tag shows how far the ticket is and opens it.
    The status bar names the ticket the checked-out branch is for.
- **GitLab** (its icon in the left bar, or ⌘K → *GitLab*): the project's merge requests, pipelines and issues, from gitlab.com or your own
  GitLab. The app only reads: nothing in GitLab is ever changed.
  - **Connect:** the server's address and a token with the scope `read_api` (GitLab: *Preferences → Access tokens*). A company certificate
    and a proxy can be given too. The token goes to that address and nowhere else; the page never gets it. Without a token, public projects
    can be read, but not discussions or job logs. The project is found from the folder's Git remote; *Choose the project…* picks another.
  - **Merge requests** start with your own open ones. Choose everyone's, those assigned to you or waiting for your review, another state, or
    search by text. One has its description and discussion, commits, pipelines, and its **changes** in the same diff as the Git page: side by
    side, F7 between changes, Alt+↑/↓ between files, auto-scroll.
  - **Save as Markdown…** makes a merge request a `.md` file and opens it: title, author, branches, status, description, commits, changed files
    and, if you like, every file's diff and the discussion.
  - **Pipelines** by branch and status, each with its jobs by stage and their logs (the last 3 MB). One that is running is read again every 10 seconds.
- **AWS Batch** (its icon in the left bar, or ⌘K → *AWS Batch*): the jobs of a queue, their status, and their logs from CloudWatch. The app only reads: it can't
  submit, change or cancel a job.
  - **Sign in** with temporary credentials: paste the access key, secret key and session token in any form AWS gives them. They stay in memory
    until you sign out, they expire or the app closes, and are never saved. When they expire, the page says so and asks for new ones. The `AWS_…`
    environment variables the app was started with work too.
  - **Or use your local AWS config:** the page lists the profiles in your `~/.aws` files, and one click uses one. *My AWS files are in another
    folder…* reads them from elsewhere. A profile with single sign-on or a role needs the AWS command line, version 2; when single sign-on has
    expired, a button signs in again in your browser. A profile's `endpoint_url`, such as LocalStack's, is used.
  - **Jobs** by queue, by the start of their name, and by status or age. An array job lists its jobs, a parallel one its nodes.
  - **One job** has its status and reason, exit code, times, attempts, command and environment (values that look like secrets are hidden), and the
    log of each attempt. While a job is going it is read again every 10 seconds, and its log is followed.
  - **Build**, on any job whose image has a GitLab build number in its tag, such as `orders:build-4821`: the build's commit, branch and time, and the commits since
    the last good run of that job. *Set it up* once for each job name: whether the number is the pipeline's in its project (`CI_PIPELINE_IID`), the pipeline's ID
    (`CI_PIPELINE_ID`) or the ID of the job that built the image (`CI_JOB_ID`), and where it is in the tag. It is tried on the open job before you save. It needs the
    job's code folder, and its GitLab connected on the *GitLab* page. GitLab is only asked once this is set up, and only read.
  - **Find the cause**, on a failed job: a page of its own that brings together what there is to know about it. It works without a project too, and only reads.
    - **Errors in its log:** those of every attempt, grouped by cause, with how often and when. A file of your code opens at its line, and *Open the log
      at the first error* goes there.
    - **Rows the errors name:** give it a pattern for the ids in your log and a saved query that uses `{{recordId}}`. It reads the rows of the records in the
      errors and of the others in the log, and says what sets them apart, such as a column that is empty in all of the first and in none of the others. With
      the column that says when a row changed, it says which changed since the job last passed. AWS doesn't record which rows a job changed.
    - **Commits that were new in this run:** the image's tag of this run and of the last one that passed are looked up in your repository, as a git tag or as
      a commit id, or in GitLab as a build number. *Likely* means a commit last changed a line the error comes from, *possible* that it changed a file in the stack trace, *unlikely* neither. When the tags say
      nothing it goes by time, and then calls nothing likely. The same image as before means it is probably not a commit.
    - **Write it up:** with [Claude chat](#claude-chat) on, Claude writes the cause, how sure that is, what isn't known and what would settle it. *See what's
      sent* shows it all first. The rows' values are left out unless you tick them.
    - **What it reads** sets this for each job name. A date or id at the end of the name doesn't count.
  - Your role needs `batch:ListJobs`, `batch:DescribeJobs` and `logs:GetLogEvents`, and `batch:DescribeJobQueues` to list the queues.
- **Job schedules** (under *Data* in the left bar, or ⌘K → *Job schedules*): when AWS starts each Batch job next, in your own time, with the same AWS sign-in. It only reads:
  it can't add, change or turn off a schedule.
  - **Where they are:** EventBridge Scheduler and the older scheduled rules of EventBridge. *Everything that AWS starts on a schedule* also lists Step Functions, Lambda and
    others. Jobs started from outside AWS, such as by a GitLab schedule, aren't known here.
  - **Overlaps:** a job is marked when a run of it is still going and the next start is within 60 minutes (or as many as you set), or before that run would usually end. How
    long it usually takes is the middle one of its last five runs that succeeded.
  - **Before a run:** a pipeline script that submits Batch jobs says so above *Run it for real*, and a preflight check can have the rule *No scheduled start of this job
    within … minutes*. Both warn; the rule only blocks when you set it to.
  - ***About*:** for a rule such as *every 6 hours*, AWS doesn't say since when it counts, so the page goes by the last run.
  - Your role needs `scheduler:ListSchedules`, `scheduler:GetSchedule`, `events:ListRules` and `events:ListTargetsByRule`, and `batch:ListJobs` for the runs. When one of the
    first four is missing, the page says which, with the text to ask for it.
- **CloudWatch logs** (its icon in the left bar, or ⌘K → *CloudWatch logs*): any log group, not only those of Batch jobs, with the same AWS sign-in. Read-only too.
  - **Find** log groups by a part of their name, and keep the ones you use at the top of the project's list.
  - **Read** the last minutes, hours or days, only lines with certain words (or a CloudWatch filter pattern), or only some log streams. New lines
    are read every 10 seconds while the page is open; untick *Follow* to stop. *Save…* writes what is shown to a file.
  - Your role needs `logs:FilterLogEvents`, and `logs:DescribeLogGroups` to list the groups; without that one, type a group's full name.
- **S3 files** (under *Data* in the left bar, or ⌘K → *S3 files*): your buckets and what is in them, with the same AWS sign-in. It only reads.
  - **Go through** a bucket's folders, by name, newest or largest first, or only names with a certain beginning. Keep the folders you use at the top of the
    project's list, or paste an `s3://` address. Addresses in a Batch job's command, parameters and environment are links to this page.
  - **Read** the start of a file (its first MB): CSV as a table, JSON set out over lines, other text as it is, and any of them gzipped. Nothing is saved on
    this computer until you press *Download…*, which writes the whole file, of any size, where you say.
  - Your role needs `s3:ListBucket` and `s3:GetObject`, and `s3:ListAllMyBuckets` to list the buckets; without that one, type a bucket's name.
- **SQS queues** (under *Data*, or ⌘K → *SQS queues*): how many messages wait in each queue, how many are being worked on, how long the oldest has waited, and where
  failed messages go. The open queue is read again every 10 seconds.
  - **Messages** are shown for dead-letter queues only. SQS has no way to look at a message without receiving it, which adds 1 to its receive count and, in a
    queue that sends failed messages on, can move it to the dead-letter queue. So the app asks you before each look, hides the messages for only 15 seconds, reads
    at most 100, and never deletes one. *Save…* writes them to a file.
  - Your role needs `sqs:ListQueues`, `sqs:GetQueueAttributes`, `sqs:GetQueueUrl` and `sqs:ListDeadLetterSourceQueues`; `sqs:ReceiveMessage` to look at messages,
    and `cloudwatch:GetMetricStatistics` for the oldest message's age.
- **DynamoDB** (under *Data*, or ⌘K → *DynamoDB*): your tables, and the items in them by key. It only reads.
  - **Search** a table or one of its indexes: the whole value of the partition key and, if you like, a value, beginning or range of the sort key. Up to 50 items
    are read at a time, and the page says how many read units that used. Click one to see it as JSON, with or without DynamoDB's types; *Save as JSON…* keeps those read so far.
  - ***Show 25 items*** reads 25 in no order, to see what a table holds. The app never reads a whole table, because that can slow down the programs that use it.
  - Your role needs `dynamodb:DescribeTable` and `dynamodb:Query`, `dynamodb:ListTables` for the list (without it, type a table's name), and `dynamodb:Scan` for *Show 25 items*.
- **Performance** (its icon in the left bar, or ⌘K → *Performance*): how busy this computer is, and what makes it so.
  - The **status bar** shows processor, memory, disk and network. Click one for the last two minutes and what uses most.
    *Hide from the status bar* takes it away; Settings brings it back.
  - The **page** charts all four over 2 minutes, 15 minutes or an hour (point at a line for the reading), and lists each task and terminal
    with everything it started: processor, memory, processes and running time, with a button to stop it. Click a heading to sort.
  - **Storage** shows each drive in or plugged into this computer: how full it is and what is free. Network drives are left out.
  - **Longest and busiest processes** lists yours, or all, by processor now, processor time so far, running time or memory, each with the
    command that ends it, to copy into a terminal: `kill` (or `kill -9` for one that doesn't react) on macOS and Linux, `taskkill` on Windows.
    The app doesn't end them itself. What the system can't do without has no command. Another user's needs `sudo`, or on Windows a
    terminal run as administrator. Passwords and tokens in the command lines shown are left out.
  - Readings are taken every 5 seconds for the status bar and every 2 while the page is open, and only while one of them is shown. They stay in
    memory and are gone when the app closes. On Windows, a PowerShell process in the background takes them.
- **Audio** (its icon in the left bar, or ⌘K → *Audio*): record meetings, record from the microphone, and send text as sound.
  - **Record meeting** records your microphone and the computer's sound (the other people, from any meeting app) at the same
    time, each on its own track plus one with both. Nothing is captured until you press it. Tell people you are recording.
    - While it records, a red dot shows on the left bar's Audio icon, and the status bar (on every page) and the window's title
      say so. The page shows a live sound wave of each, Pause and Stop.
    - The recordings are listed on the page: listen to everyone or one track, rename, export (`.ogg`; with ffmpeg also `.mp3`, `.m4a`
      and `.wav`), delete. An hour takes about 50 MB. If the app stops, everything but about the last second is kept.
    - They are plain files, readable only by your user, in `recordings/` in the app's data folder. The sound is never sent anywhere,
      and a transcript only when you have Claude write [its notes](#meeting-notes). They are not part of a backup.
    - Windows needs no permission for the computer's sound. macOS needs 14.2 or later, and asks once; if you said no, allow it in
      System Settings → Privacy & Security → Screen & System Audio Recording → System Audio Recording Only. When the app is
      started from a terminal, macOS asks for the terminal app instead. Linux needs PulseAudio or PipeWire.
    - With speakers, the microphone also hears the others. A headset keeps the two tracks apart.
  - <a id="speech-to-text"></a>**Speech to text** writes down a recording with the Whisper you have installed. On the Audio page (or in *Chat settings*), press **Find my Whisper**.
    - It looks for whisper.cpp, the Python command and their models in the usual folders, tests what is there, and fills in the first that works. Others that it
      found are listed, to use instead. It only tries a model that is already on the computer, so that nothing is downloaded.
    - When there is none, or a part is missing, it shows the commands to get it, with a copy button. You run them yourself, then press **Look again**.
    - Is yours somewhere else? Fill in the settings by hand, and press **Test**.
    - It can be [whisper.cpp](https://github.com/ggml-org/whisper.cpp)'s `whisper-cli` with a model file, the Python `whisper` command
      (or one that takes the same options, or a `python` that has it), or a server running on this computer: whisper.cpp's
      `whisper-server`, or one that works like OpenAI's `/v1/audio/transcriptions`.
    - The sound never leaves the computer. Only `localhost`, `127.…` and `::1` are accepted as a server; any other address is refused.
      What a program or server of yours does with it is up to that program. Python's Whisper downloads a model it was given by name
      the first time.
    - Your microphone's lines are marked **Me** and the computer's sound **Others**, with the time of each. Click a time to listen from there.
      What Whisper makes up where nobody speaks is left out.
    - The text is `transcript.md` next to the recording, and opens in the Markdown editor. Changes you make there show on the Audio page.
  - **Record** saves a WAV (or `.m4a`, `.mp3`, `.flac`) where you choose. It runs
    [ffmpeg](https://ffmpeg.org) from this computer, or sox's `rec` on macOS and Linux, so install one first
    (`brew install ffmpeg`, `sudo apt install ffmpeg`, `winget install ffmpeg`). The app's pages don't get the
    microphone for this.
    - The page shows a live wave of the sound, so you see that the microphone hears you.
    - The status bar shows the time while it records, on any page; click it to stop. Stopping (or quitting) asks the recorder to
      finish the file, so it is complete.
    - The first recording makes macOS ask whether the app may use the microphone. If you said no, allow it in
      System Settings → Privacy & Security → Microphone.
    - Another microphone: on macOS a name or number from `ffmpeg -f avfoundation -list_devices true -i ""`, on
      Linux a PulseAudio source, on Windows a name from `ffmpeg -list_devices true -f dshow -i dummy` (empty: the
      first one). With sox it is `AUDIODEV`.
  - **Text as sound** plays text on the speakers now (for a computer that is recording to decode) or saves it
    as a WAV. **Fast** takes about two seconds for a sentence and is made for a room with echoes; both computers need a version of
    API Workbench that has it. `audiomodem.py`'s format, at 50, 100, 200 or 400 baud, is there for that script and older versions. It is slower, and
    a room's echoes easily spoil it.
  - **Decode** reads a message out of a WAV (a recording, or one saved here), verified by its SHA-256. Text is
    shown with Copy; other bytes can be saved.
  - The same features are in the VS Code extension's commands.
- **Settings:** theme (dark / light / system), zoom and layout.

## Running in CI

`bin/api-workbench.js` runs a project's requests without the app's window, with the same checks as
the collection runner: assertions, script tests, snapshots, spec errors and HTTP status.

```bash
node bin/api-workbench.js run "Pet Store" --env staging --junit results.xml
```

It exits with **0** when everything passed, **1** when anything failed, and **2** for bad arguments
or setup (unknown project, environment or folder; missing files). `npm run cli -- run …` does the
same, and `npm install -g .` (or `npm link`) in this folder puts an `api-workbench` command on your
`PATH`.

**Where the project comes from:**

- **`--config path/to/api-client.json`:** the file is applied in memory, as the app would apply
  it, including its specs. Nothing else is needed, which makes it the usual choice in CI. The
  project name may be left out.
- **A project name:** read from the app's data folder (`db.json` and `specs/`, see [Data](#data)).
  Use `--data <dir>` to point at another copy of that folder. The defaults are:
  - macOS: `~/Library/Application Support/api-workbench/`
  - Windows: `%APPDATA%\api-workbench\`
  - Linux: `~/.config/api-workbench/`

A run never writes to the app's data. Values set by extract rules and scripts last for the run only,
and nothing goes to History.

**Options** (`--help` lists them all):

| Option | |
|---|---|
| `-e, --env <name>` | Environment. Default: the project's active one. |
| `-f, --folder <name>`, `--feature <name>` | Only one folder, or one feature group's requests. |
| `-n, --iterations <n>`, `-d, --data-file <file>` | Run n times, or once per row of a CSV (first row = column names) or JSON array, with the columns as variables. |
| `--delay <ms>`, `--bail` | Pause between requests; stop at the first failure. |
| `--var name=value` | Set a variable (repeatable). |
| `-k, --insecure`, `--ca-file`, `--cert` + `--key`, `--pfx`, `--proxy`, `--http2` | Override the environment's Network settings. The certificate passphrase comes from `AW_PASSPHRASE`. |
| `--junit <file>`, `--json <file>` | Write JUnit XML (as the Runner page exports it) or the results as JSON. |
| `-v, --verbose` | Also show script `log()` output and warnings for passing requests. |
| `list` | `api-workbench list [--data <dir> \| --config <file>]` lists projects, environments, folders, pipelines, tasks, snapshot sets and preflight checks. |

**Secrets.** Secret variables are blank in `api-client.json`, so the run needs their values from CI:

- an environment variable `AW_VAR_<name>`, e.g. `AW_VAR_clientSecret` for `{{clientSecret}}`;
- or `--var name=value`, which wins over `AW_VAR_`. Command lines can show up in process lists, so
  prefer `AW_VAR_` for secrets.

A secret variable that is still blank gets a warning. Secret values are never printed, nor written to
the JUnit or JSON files: they show as `[REDACTED]`. That covers variables marked secret, variables
whose names look like credentials (`token`, `password`, `apiKey` …), auth tokens and passwords,
cookies, fetched tokens, and anything shaped like a JWT or a `Bearer` credential.

**Output.** Each request prints PASS or FAIL with its method, name, status and time. A failure also
shows its URL and every failed check. A summary and the list of failures come last. Under GitHub
Actions (`GITHUB_ACTIONS=true`), failures also become `::error` annotations. Colour is used on a
terminal; `NO_COLOR=1` or `--no-color` turns it off, and `FORCE_COLOR=1` turns it on for CI logs.

**What doesn't run:** WebSocket, SSE and GraphQL subscription requests fail in a run, as they do in the app's runner, so
keep them out of the folders you run. `run` doesn't start tasks (local services): start the service
under test in an earlier CI step, or with a pipeline that has both.

**Scripts** run in a worker thread with a fresh JavaScript context, as in the app: no `require`,
`process`, files or network, an empty environment, and the same 5 s limit. Node's `vm` is not as
strong a boundary as the app's Chromium sandbox, so run collections you trust, as with any test
code in CI.

**GitHub Actions example**, for a service repository with an `api-client.json` (replace
`your-org/api-workbench` with wherever your copy of this app lives):

```yaml
name: API checks
on: [push, pull_request]
jobs:
  api:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with: { repository: your-org/api-workbench, path: .api-workbench }
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      # The command-line runner doesn't need Electron, so skip the dev dependencies.
      - run: npm ci --omit=dev
        working-directory: .api-workbench
      # … start the service under test here …
      - run: node .api-workbench/bin/api-workbench.js run --config api-client.json --env staging --junit api-results.xml
        env:
          AW_VAR_clientSecret: ${{ secrets.STAGING_CLIENT_SECRET }}
      - uses: actions/upload-artifact@v4
        if: always()
        with: { name: api-results, path: api-results.xml }
```

**Windows:** the command works the same in Command Prompt and PowerShell. Set secrets with
`set AW_VAR_token=…` (Command Prompt) or `$env:AW_VAR_token = '…'` (PowerShell), and quote names
that contain spaces with double quotes.

### Pipelines, tasks and snapshots

Scripts and build servers can also run a saved pipeline or task, and compare database rows before and after a job:

```bash
set -e
api-workbench snapshot take "Job rows" --out before.json
./run-job.sh                       # or: api-workbench task "Nightly load", or: api-workbench pipeline "Check the export"
api-workbench snapshot take "Job rows" --out after.json
api-workbench snapshot compare "Job rows" before.json after.json --allow added
```

| Command | Exit code |
|---|---|
| `pipeline <name>` | **0** passed, also with warnings. **1** a step failed, or it was stopped. **2** it couldn't begin. |
| `task <name>` | **0** the task ended with exit code 0. **1** it failed or was stopped. It has no time limit. |
| `snapshot take <set> --out <file>` | **0** saved. **2** not saved; an earlier snapshot in that file is removed first, so a script can't compare an old one. |
| `snapshot compare <set> <before> <after>` | **0** nothing differs. **1** rows differ, or there were none on either side. **2** they can't be compared. |

- They find things by name, also those that belong to no project. When two projects have one of that name, add `--project <name>`. `list` shows the names.
- **Steps mean the same as in the app.** A failed step shows its last 30 lines; `--verbose` shows all output while it runs. `--json` and, except for a
  task, `--junit` write the result to a file.
- **What a script asks for** when it runs (`ask`) comes from `AW_VAR_<name>` or `--var`. Without it, the pipeline doesn't begin.
- **Database passwords** come from `AW_DB_PASSWORD`, or from `AW_DB_PASSWORD_<CONNECTION>` (`AW_DB_PASSWORD_ORDERS_TEST` for *Orders test*) when a
  project has several connections, or from the connection's password command.
- **Everything that was started is stopped** when the command ends, including services that a pipeline in the app would leave running.
- **Differences that are fine:** `--allow added,removed,changed` takes any of the three, and `--allow-empty` accepts no rows at all. `--pairs` compares
  each query with the one it is paired with, such as an old version's table with the new one's; one snapshot is enough for that.
- **A snapshot file holds the rows as they are, unencrypted**, readable by your user only. Keep it out of a build's artifacts when the rows are
  sensitive. The result names how many rows differ; `--verbose` and `--json` also show the rows.
- **What runs may reach** counts here too. `--json` has the addresses that were refused (`refused`) and those that got past (`gotPast`).
- Nothing goes into the app's data: no earlier runs, no recorded runs, and these snapshots don't show on the Database page.

## Data

The app's data lives in its user-data folder (macOS: `~/Library/Application Support/api-workbench/`):

| File | Contents |
|---|---|
| `db.json` | Projects, features, notes, to-dos, epics, token sources and settings, including secrets (encrypted with the OS's protection; file readable by your user only). |
| `history.json` | The last 200 sends, with credentials removed from headers, URLs and bodies. |
| `chats.json` | The last 500 Claude chats, with credentials removed (readable by your user only). |
| `knowledge/` | Knowledge, once it's turned on: what was said in Claude Code sessions, without the credentials that were recognised, and an index of it. Not encrypted (readable by your user only), and not in a backup. |
| `timings.json` | Each request's last 300 response times (time, status, environment), for its trend. |
| `accounts.json` | Session-toolbar test accounts, their passwords and TOTP secrets encrypted (readable by your user only). |
| `connections.json` | GitLab servers and Rally, their tokens and keys encrypted like the secrets in `db.json` (readable by your user only). |
| `file-index/` | A cache for searching in files. Safe to delete. |
| `story-reads/` | Story changes: the files you ticked off and their text at the time, compressed but not encrypted (readable by your user only). |
| `local-history/` | Earlier versions of files (Local history), compressed but not encrypted (readable by your user only). |
| `md-history.jsonl` | Markdown history: the path of each Markdown file you opened and when, not encrypted (readable by your user only). |
| `drafts/` | Unsaved text of files open in the editor, until it's saved or thrown away (readable by your user only). |
| `job-runs/`, `db-snapshots/` | Recorded runs of tasks and database snapshots, encrypted with the OS's protection where there is one. |
| `retention.json`, `pins/` | Automatic cleanup: its limits, and the ids of pinned runs and snapshots. |
| `pipeline-runs/` | The last 30 runs of each pipeline, or as many as automatic cleanup is set to: results and output without known secrets, encrypted like recorded runs. |
| `schedule-runs/` | When each schedule last ran and how it went (the last 20 runs, with the message of a failed one), not encrypted (readable by your user only). |
| `alerts/` | What each alert last found: ids of failed jobs and pipelines, and the last 50 failures with their names and reasons, not encrypted (readable by your user only). |
| `specs/` | Attached spec documents. |
| `proxy-ca/` | The proxy's local CA and its key, encrypted (readable by your user only). |
| `restored-files/` | Files a backup restore copied here because their original path was missing. |
| `vscode/` | The VS Code page: its editor, plugins and their data. Only there once you turn it on; removed from Settings. |
| `mcp.json` | While the MCP server is on: its address and token, for `bin/api-workbench-mcp.js` (readable by your user only). |

**Stored data** (⌘K → *Stored data*, or Settings → Files) shows what each kind takes. *Clear caches and logs* clears the page cache, the file index, live
log lines and received traces at once; history, response times, recorded runs, snapshots, local history, Claude chats, Knowledge and meeting recordings are deleted one
kind at a time, each after a question. Projects, notes, accounts, specs and unsaved text are never touched by it.

**Automatic cleanup,** on the same page, is off until you turn it on. Choose how many recorded runs, pipeline runs and snapshots to keep and for how long. *See
what would be deleted…* lists every one before you agree. After that it runs when the app or the VS Code extension opens, and after each run. It never deletes
what you pinned, the latest run of a task or pipeline, its latest run that worked, or a run that is still going. A run's snapshots stay and go with it.

**One window, shared data.** Starting the app while it's open brings its window to the front. When the VS Code extension
uses the same folder, what it saves shows up in the app within a second, and changes made in both are merged: different
requests, or different fields of one request, are all kept. If both change the same field at the same moment, the app keeps
its own version and says which item it was. Open tabs and layout stay the app's own. History, response times and test
accounts are merged when saved.

Don't edit these by hand. To move to another computer, use **Back up everything** and **Restore from backup**. Use `api-client.json` instead ([docs/CONFIGURING.md](docs/CONFIGURING.md)).

## Layout

```
main.js                 App lifecycle; registers each main/*.js module's IPC handlers
main/
  windows.js            Main + Tools windows, navigation lock-down
  storage.js, secrets.js db.json in userData (mode 600), merged when another program saved it; which values are secrets (redaction, exports)
  http.js, network.js   Request transport, phase timing, binary, multipart and file bodies; TLS / client certs / proxy / HTTP/2
  protocols.js          WebSocket (ws), Server-Sent Events, gRPC (@grpc/grpc-js + proto-loader)
  grpcreflect.js        gRPC server reflection: services and descriptors from the server, without a .proto file
  proxy.js, proxyca.js  Intercepting proxy; local CA + leaf certificates (node-forge)
  mock.js               Mock server from a spec's route table; stateful store and faults
  fakewhen.js           Conditions on a request, for the fake services
  load.js               Load test runner and statistics
  springquery.js        Queries in code: a Spring @Query as SQL, through the project's own Hibernate (java/QuerySql.java); springcode.js reads them from the
                        code and turns changing ones into a query for their rows, javaproject.js finds JDKs and a Maven or Gradle classpath
  netguard.js           What a run may reach: the refusing proxy, the connection watch, and where an address is set; netguard/ has the Java add-on's source and how to build it
  settingscheck.js      A program's settings compared between environments; codesettings.js reads them from the code, settingsfiles.js from files
  releasecheck.js       Release check: which of a story's commits a release branch has, and what the missing ones need
  localaws.js           Local AWS: runs the stand-in and creates what is on the list; awsnames.js finds the names in the code
  threaddump.js         Java programs on this computer and their thread dumps, through the JDK's jcmd
  specs.js              Find / read / bundle / store OpenAPI documents (YAML via js-yaml)
  repofiles.js          Requests as YAML files in the repo (write / read / watch)
  git.js                Endpoint history, branches, file versions
  gitrepo.js            The Git page: graph, staging, commits, branches, merging, stashes, remotes
  gitcopies.js          Worktrees and other clones of a repository
  gitcompare.js         Comparing two branches, also between clones
  coverage.js           Test coverage of changed lines, from JaCoCo's reports; the command that makes one
  suspects.js           Find the cause: the commits that were new in a failed run, and the lines of the stack trace they changed
  joblog.js             Find the cause: the errors in a job's logs, and the record ids in them and beside them
  aws.js                Reading AWS Batch jobs and CloudWatch logs, local AWS profiles: credentials in memory, signed requests
  awsstore.js           S3 files and SQS queues, for aws.js
  awsschedules.js       what AWS starts on a schedule, for aws.js
  dynamo.js             DynamoDB: tables and their items by key, for aws.js
  gitlab.js             Reading GitLab: merge requests, pipelines, job logs, issues
  alerts.js             Watching Batch jobs and GitLab pipelines for failures, and the notifications
  rally.js              Reading Rally: iterations, stories, defects, tasks, discussions
  connections.js        Servers with a token: kept sealed, and asked over HTTPS (certificate, proxy, size limits)
  update.js             Updates of the installed app from GitHub releases
  tasks.js, logs.js     Local services; log stores, tailing, correlation search
  logscan.js, timeline.js   A log's errors grouped by cause; the log entries that name a record
  serverlogs.js         Server log sources (ssh / kubectl / docker / files): tail commands and search
  backup.js             Files a full backup carries (.proto files with imports, certificates); restoring missing ones
  perf.js               Performance: processor, memory, disk, network and processes on each system
  otel.js               OpenTelemetry receiver (OTLP/HTTP + gRPC) and per-trace span store
  history.js            history.json (redacted)
  timings.js            timings.json: response times per request (trends)
  files.js, folders.js  Save / open dialogs, open in default app, folder compare
  cleanup.js            Stored data: sizes by kind, clearing caches and logs, deleting one kind
  retention.js          Automatic cleanup: limits, pins, and deleting runs and snapshots past them
  localhistory.js       Local history: versions of files on each save or change on disk
  mdhistory.js          Markdown history: every Markdown file that was opened, and when
  stories.js            Story changes: each branch's changed files, and what was read of them; claudeedits.js: what Claude Code edited
  obsidian.js           Obsidian vaults: those on this computer, a vault's settings for new and daily notes; notetags.js: a note's tags;
                        dataview/: Dataview queries (parse.js reads them, notes.js a note's fields and tasks, engine.js answers in the file index's thread)
  meetingnotes.js       Meeting notes: the recordings that have a transcript, and transcript files; only reads
  projectfiles.js       Files open in the editor: read, save, create, rename, trash; drafts of unsaved text
  menu.js               The menu bar, built from what the page sends (renderer/app/menus.js); the other windows' small menu
  fileindex.js          The file index's worker (fileindex-worker.js): names, text search, changes on disk; its logic is in filesearch.js
  terminal.js           The terminal's shells (node-pty); running one command line in a shell
  vscode.js             The VS Code page: downloads, checks and runs the editor; only this app's window can reach it. vscode-link/ is the plugin in it that opens files
  projectcommands.js    Finds .vscode command files and Spring services below a folder
  audio.js              Audio page: recording (ffmpeg / sox), playing and saving text as sound, decoding WAVs
  meetings.js           Meeting recordings: files, permission to capture; oggopus.js writes the Ogg files
  whisperfind.js        Finds the Whisper on this computer and its models, and has the commands to get one
  whisper.js            Speech to text: runs the local Whisper program or asks the local server; transcript.js makes a recording's transcript.md
  dictate.js            Speaking to the Claude chat: listens and has Whisper write it down, in memory only
  yaml.js               Reading YAML: text that repeats its parts too many times is refused
  soundlevel.js         How loud a recording is, for its wave
  audiomodem.js         Text as sound in audiomodem.py's format (encode / decode); audio-decode-worker.js runs decodes
  fasttones.js          Text as sound at the Fast speed, for a speaker and a microphone in a room
  login.js, har.js, accounts.js, totp.js   Session toolbar: login window, capture, test accounts
  setuptool.js          The tools with which Claude looks for files and changes the setup when asked to
  claude.js             What Claude can be told about a response or the login page, secrets removed
  bedrock.js, chat.js   Claude chat: the connection to Amazon Bedrock; one question and its answer, tools, earlier chats
  sessions.js           Claude Code's saved sessions on this computer: the list, and reading one
  knowledge.js          Knowledge: runs knowledge-worker.js (the kept copy of those sessions, its index and the search) in a thread
  claudesetup.js        Claude Code's setup: skills, commands, subagents, CLAUDE.md, hooks, MCP servers, plugins, permissions
preload.js              window.electronAPI: the only bridge from pages to main (channel names must match main/*.js)
bin/api-workbench.js    Command-line runner entry (Running in CI)
cli/
  main.mjs, args.mjs    Commands and options; exit codes
  load.mjs              db.json or api-client.json → in-memory DB; project / environment / scope, --var and AW_VAR_
  node-api.mjs          window.electronAPI for Node: calls main/http.js, protocols.js and specs.js directly
  sandbox.mjs, sandbox-thread.cjs   Script sandbox for Node (worker thread + vm context)
  app.mjs               For saved things: by name, database passwords, and main/'s tasks and logs without the app's window
  jobs.mjs, snapshot.mjs, preflight.mjs   The pipeline and task, snapshot, and preflight commands
  report.mjs            Console progress, JUnit / JSON files, secrets redacted

renderer/
  shared/               html.js, json.js, mime.js, highlight.js (syntax colouring), icons.js (SVG icon set), dynvars.js ({{$uuid}} …),
                        notesview.js, logview.js (shared by windows), diff.js, markdown.js, notify.js, failures.js (errors nothing caught, as notices)
  toolbar/              Session toolbar
  tools/                Tools (side panel / own window)
  app/
    store.js            DB + UI state (shapes documented at the top), lookups and mutations
    outside.js          Showing what the VS Code extension saved (../shared/merge.js merges it)
    http.js             Stored request → wire request; send (scripts, token sources, extract rules, retries)
    protocols.js        Request kinds: GraphQL body + schema, gRPC methods, WebSocket / SSE streams
    subscriptions.js    GraphQL subscriptions over those streams
    editor.js           Code editor + URL field variable highlighting and autocomplete
    jsonpath.js         Response filter
    scripts.js, script-worker.js   Pre / post scripts in a worker; postman-api.js: Postman's pm.* for them
    collection.js, postman.js   Project export and import; reading Postman collections and environments
    insomnia.js, bruno.js, bru.js, importing.js   Reading Insomnia and Bruno files, by way of postman.js
    bruno-api.js        Bruno's bru, req and res for imported scripts
    runner.js           Collection runner (with a beforeSend hook for breakpoints), judging, JUnit
    replay.js           History "send again with one change" and response comparison
    verify.js           Assertions, snapshot and spec checks on a finished send (app and command line)
    tokens.js           Token sources, JWT inspection
    tasks.js            Task / log state in the renderer
    pipelines.js, pipelinecompare.js   Pipelines: the order their steps run in; what newly fails since an earlier run
    runnables.js        Tasks and pipelines by name or tag, for Claude
    batchwait.js        A pipeline's step that waits for an AWS Batch job
    repo.js, config.js  Requests as repo files; api-client.json applying and export (configparts.js: its later sections)
    setupjson.js        The Setup as JSON page: what an edited text changes; jsonat.js: lines and suggestions in it
    backup.js           Full backup and selective restore (ids remapped, files relinked)
    mdrender.js, mdlive.js, mdlinks.js, mdtable.js   Markdown: the reading view, the live view, what links mean, tables
    vault.js, notequeries.js   Obsidian vaults: which are connected, daily notes; the SQL blocks in their notes; dataview.js: Dataview queries
    meetnotes.js        Meeting notes: reading a transcript, what Claude is given, the note; actions/vaultnotes.js saves a note to a vault
    bar.js              The left bar's icons: their order
    claudesetup.js      The Claude Code setup page: what is shown of it, and in which words
    commandfile.js, projectcommands.js   Project commands: the .vscode files, and what an entry becomes
    apidocs.js          The Swagger viewer's documents
    reviewmd.js         A branch comparison written out as Markdown
    gitlab.js, gitlabmd.js   GitLab page: its state, and a merge request written out as Markdown
    coverage.js           Which changed lines no test runs, on Compare branches and in a ticket's Tests step
    storypath.js, storycheck.js   From a Rally ticket to its merge request: the four steps, and holding its acceptance criteria against a branch
    testplan.js         A QA test plan from a Rally ticket: its format, what Claude is given, where it is saved
    rally.js, rallypage.js, richtext.js   Rally page: its state, what a ticket shows in which order, and making other people's HTML safe to show
    todos.js            The to-do list and reading ticket IDs out of text
    menus.js            The menu bar: every entry, its key and when it can be used; actions/menubar.js runs them
    places.js           Back and Forward, the last edit and the tabs closed last
    recentfiles.js      The files that were in front last (the Files view's Recent files, File → Open Recent)
    knowledge.js        Knowledge: its state, and the words that were found
    mdhistory.js        Markdown history: its state, and the list by day and by file
    groups.js           The editor area: open tabs, the sides and the windows of tabs
    tabwindows.js       Tabs in windows of their own: the main window draws in them (../shared/front.js: the one in front)
    snapshot.js, report.js, recorded.js, actuator.js, logwatch.js, logscan.js, timeline.js, fakes.js, aws.js   Snapshot tests, bug reports, proxy → mock routes,
                        Actuator parsing, log watch rules, log scan settings, record timeline, fake services
    actions/jobbuild.js   The GitLab build a Batch run used: the card on the AWS Batch page, and what Find the cause goes by
    jobcause.js         Why a failed job failed: what stands out in its rows, how likely each commit is, what Claude is given
    hang.js, threads.js   Why it hangs: its state and what Claude is given; reading thread dumps and finding what is stuck
    codequery.js, querymarks.js   Queries in code: their state, values and SQL to show; Run query above each @Query in the editor
    reach.js            What runs may reach: the list, reading addresses, and what a run is given
    settingscheck.js    Settings check: its setup, and what each result means in words
    releasecheck.js     Release check: its state, and what each result means in words
    localaws.js         Local AWS: its setup, rules for names, and what an item is in words
    undo.js, a11y.js    Undo for deletes; keyboard tree and accessible names
    openapi/            spec analysis, schema checks, validation, examples, docs, drift, diff, mock routes, fuzz cases
    events.js           Event delegation (click → actions, input/change → fields)
    views/              One render module per region or page: activity.js (icons, sidebar views), editors.js (tabs, sides),
                        panel.js (bottom panel), layout.js (request/response split, side panel, status bar)
    actions/            data-action handlers grouped by area
assets/                 logo.svg (the app's mark) and icon.png (it rendered at 512 px: window and dock icon)
docs/                   CONFIGURING.md, api-client.schema.json, examples/
test/                   node:test suites (renderer modules imported directly with a stubbed window.electronAPI)
```

## Common changes

- **New main-window button:** render it with `data-action="name"` in a `renderer/app/views/`
  module and add a `name` handler to the matching group in `renderer/app/actions/`.
- **New page:** add its render function to `PAGES` in `renderer/app/views/index.js`, its title and icon to
  `PAGE_INFO` in views/editors.js, and open it with `setPage('name')`. If its action also reads data, add that action
  to `PAGE_ACTION` in actions/core.js, so a tab kept from the last start reads it too. Redraw it with
  `renderPage('name')`, which does nothing while it isn't on screen.
- **New request tab** (Params, Body …)**:** add it to `REQUEST_TABS` / `TAB_BODIES` in `renderer/app/views/request.js`.
  For other request kinds, use `KIND_TABS` (protocols.js) and `KIND_TAB_BODIES` (views/kinds.js).
  Map its inputs in `ON_INPUT` / `ON_CHANGE` (events.js).
- **New per-request UI state:** add it to `newTab()` in `store.js` and read it via `activeTab()`.
- **New request field:** document it in `store.js`, give it a default in `normalizeRequest()`, and
  use it in `buildRequest()` (http.js). If it should be shared, also add it to repo.js (request files)
  and config.js plus `docs/api-client.schema.json`.
- **New main-process capability:** add an `ipcMain.handle` in the relevant `main/*.js` module's
  `register()`, then expose it in `preload.js`.
- **Icons:** add a path to `renderer/shared/icons.js` and use `icon('name')`.
- **Spacing:** use the utility classes at the end of `styles/app.css`, not `style="…"`.
