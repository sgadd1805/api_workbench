# Configuring API Workbench for a project

This guide is for people and AI assistants setting the app up for a codebase. **The short version:
write an `api-client.json` in the project's code folder and let the app apply it.** Don't edit the
app's own data files.

Every feature that has saved settings can be set up from `api-client.json`. The
[feature map](#2-feature-map-where-each-feature-is-configured) shows which key covers which feature,
and names the few things that are entered in the app on purpose (secrets, and switches that send
data off this computer).

Contents:

1. [`api-client.json`: applying it](#1-api-clientjson-applying-it)
2. [Feature map: where each feature is configured](#2-feature-map-where-each-feature-is-configured)
3. [Reference](#3-reference)
4. [Recipes](#4-recipes)
5. [Export a project as `api-client.json`](#5-export-a-project-as-api-clientjson)
6. [Import just some requests](#6-import-just-some-requests)
7. [Back up and restore everything](#7-back-up-and-restore-everything)
8. [Sharing requests through git: request files](#8-sharing-requests-through-git-request-files)
9. [The app's data files (don't edit by hand)](#9-the-apps-data-files-dont-edit-by-hand)
10. [Checking your work](#10-checking-your-work)
11. [Running the checks in CI](#11-running-the-checks-in-ci)

## 1. `api-client.json`: applying it

Put `api-client.json` at the root of the project's code (the folder you'd set as the project's
*code folder*). The app offers **Apply**:

- when a project whose code folder contains the file is selected or the app starts, and the file
  is new or changed since it was last applied;
- from **Project → Apply api-client.json**, or the command palette (⌘K / Ctrl+K → "api-client");
- from **Import → api-client.json (project setup file)…** for a file anywhere. Its folder becomes
  the code folder for relative paths;
- from **Project → Setup as JSON… → Load a file…**, which shows what would change before anything does;
- in the VS Code extension, also when the app opens and a folder open in VS Code has the file at its root and no project
  uses that folder yet: **Import** on that notice puts it in the project the file names, or a new one.

Before applying, the app lists anything the file would add or change that runs on your computer or
affects TLS, and waits for you to confirm. That covers task and log-source commands (and their
working folder, JDK, JVM options and env), the SSH / Kubernetes / Docker settings of log sources,
project and request scripts, an environment's certificate checks, CA file and proxy, and the proxy's
`insecureUpstream` / `decryptHttps`. It also covers schedules, the command that runs a ticket's tests, the Maven settings file,
the JDK, the programs of Whisper and local AWS, the connection of Claude chat, and GitLab and Rally servers. A file you applied before and haven't changed asks nothing.

The format is defined by [`api-client.schema.json`](api-client.schema.json). Point your editor at it
with `"$schema"` for completion and validation. [`examples/api-client.json`](examples/api-client.json)
is a complete example that uses the most common sections.

### Setup as JSON: the same thing inside the app

**Project → Setup as JSON…** (also in the command palette, and **Edit as JSON…** on the Settings page) shows
the setup as it is now, in this format, in an editor. On the left you choose what: the app's settings, a project, or what belongs
to no project.

- While you type it offers the names and values that fit, and says on which line something is wrong.
- **Review changes…** lists what your edits add, change and remove. Untick what you don't want. Nothing changes before you press
  **Make … changes**, and **Undo** takes it back.
- Unlike applying a file, **what you take out of the text is removed**. A thing of which only the name changed is renamed, and keeps its password and history.
- Passwords, tokens and secret values aren't in the text, and stay as they are. A database connection that gets another host or port
  forgets its password.
- **Load a file…** adds what an `api-client.json` holds to the text. **Save as a file…** writes the text to a file; a project's file is
  without the folders that only mean something on your computer.

### How applying works

- Everything is **matched by name**:
  - the project: the one selected, else `project.name`, else a new one;
  - environments, folders, features, tasks, log sources and token sources by name;
  - requests by name within their folder;
  - notes by title; to-dos by their text; test accounts by label and environment;
  - schedules by what they run; alerts by what they watch; GitLab servers by address.
- A file with only `settings`, `todos`, `epics`, `tokenSources` and notes with `"global": true` is about the app itself. It needs no project, and makes none.
- What the file says **wins** for the fields it sets. Fields it leaves out are kept.
- **Nothing is deleted.** Remove things in the app, or on the *Setup as JSON* page. Some lists are replaced as a whole: the dashboard's panels,
  the vaults, and the other lists in `settings`.
- Relative paths are relative to the code folder. That covers specs, `.proto` files and include
  folders, certificates, log files and task working folders. Write them with `/`; they work on
  Windows too (`certs/ca.pem` becomes `C:\code\orders\certs\ca.pem`). Exports write them the same way.
- Order doesn't matter in the file. The app applies token sources first, so requests can refer to
  them by name.
- After applying, the app:
  - attaches the specs listed under `specs` (URL specs need the service running);
  - links requests that name an `operation` to it in those specs;
  - adds new test accounts.

  Then it reports what changed and any warnings.

### What never goes in the file

**Never put real tokens, passwords or keys in `api-client.json`.** It is meant to be committed.

- Use `{{variables}}` in auth, headers, bodies and token sources. Mark the variable
  `{ "secret": true }` and each person enters their own value in **Environments**.
- Certificate passphrases, test-account passwords and TOTP secrets are entered in the app. The file
  has no field for them, and a `passphrase` in `network` is ignored.
- The tokens of GitLab and Rally. A file can name the servers; each person enters their own token on the page.
- Some switches can only be turned on in the app, and a file can't do it:
  - **Claude chat**, which sends what you ask about to your company's Amazon Bedrock. A file can set its connection; changing
    that turns the chat off until you have checked it;
  - **letting other devices use the proxy**, which opens a port to your network;
  - the **MCP server**, **keeping past Claude Code sessions** for the Knowledge page, **updates by themselves**, and the **VS Code page**;
  - **automatic cleanup**, which deletes runs and snapshots. A file can set its limits; new ones count once you have seen what they would delete;
  - storing secrets **without encryption**.

## 2. Feature map: where each feature is configured

| Feature (see the README) | In `api-client.json` | Entered in the app only |
|---|---|---|
| Projects, folders, requests | `project`, `folders[]`, `requests[]` | |
| Environments and variables | `environments[].variables` (secret, disabled) | Secret values |
| Login URLs (Session toolbar) | `environments[].loginUrls` | |
| Per-environment TLS, client certificates, proxy, HTTP/2 | `environments[].network` | Certificate passphrase |
| Auth: bearer, basic, API key, AWS Signature, Digest, NTLM, inherit, none | `auth` on project, folder or request | Literal tokens, passwords and keys |
| Token sources (OAuth client credentials, password grant, login request, browser sign-in) | `tokenSources[]`, used with `auth: { "type": "token", "source": … }` | Client secrets (use `{{variables}}`) |
| Session test accounts (Creds) | `accounts[]` | Passwords, TOTP secrets |
| Cookie jar | `project.cookies` (no secrets: usually left to *Use session*) | |
| Scripts: pre-request and post-response, project-wide | `scripts` on request and project | |
| Assertions, extract rules, timeout, redirects | request `assertions`, `extract`, `timeoutSec`, `followRedirects` | |
| GraphQL, gRPC, WebSocket, Server-Sent Events | request `kind` + `graphql` / `grpc` / `ws` | |
| Snapshot tests | request `snapshot` (`status`, `json` or `body`, `ignore`) | |
| OpenAPI specs | `specs[]` | |
| Request ↔ spec operation link | request `operation` | |
| Feature groups (sidebar → Current work) | `features[]` | |
| Server-log correlation (`X-Request-Id`, `traceparent`) | `project.correlation`, `project.traceUrl` | |
| Tasks (local services), recorded runs | `tasks[]`, `tasks[].totals`, `tasks[].record`, `tasks[].snapshots` | |
| Log sources: file, command, SSH, Kubernetes, Docker | `logSources[]` | |
| Log watch (flagged lines) | `project.logWatch` | |
| Log scan (errors by cause) | `project.logScan` | |
| Find the cause of a failed AWS Batch job | `project.jobCauses` | |
| Record timeline | `project.timeline` | |
| Database: connections, read-only queries, snapshots, preflight checks | `databases[]`, `queries[]`, `dbSnapshots[]`, `preflights[]`, `tasks[].preflight` | Passwords are entered in the app. |
| Liquibase: which changes have run | `changelogs[]` | |
| Compare the schemas of two databases | `schemaComparisons[]` | |
| What a database role may do in each environment | `permissionChecks[]` | |
| Schedules | `schedules[]` | |
| Alerts for failed AWS Batch jobs and GitLab pipelines | `alerts[]` | |
| Dashboard | `project.dashboard` | |
| Settings check | `project.settingsCheck` | |
| Release check | `project.releaseCheck` | |
| Spring `@Query` run from code | `project.springQueries` | |
| The tests of a ticket | `project.tests` | |
| GitLab and Rally | `settings.servers`, `project.gitlab`, `settings.rally` | Tokens |
| Fake services and their scenarios | `fakeServices[]`, `fakeScenarios[]` | Starting them and choosing a scenario |
| Local AWS: a stand-in on this computer | `localAws`, `tasks[].localAws`, `settings.localAws` | The values of secrets |
| AWS Batch jobs, CloudWatch logs, S3 files and SQS queues | `project.aws` | Signing in to AWS |
| Spring Boot Actuator | `project.actuatorBase` | |
| Requests as files in the repo | `project.repoDir`, `project.repoSync` | |
| Notes, to-dos, epics of stories | `notes[]`, `todos[]`, `epics[]` | |
| OpenTelemetry receiver | `settings.otel` | |
| Intercepting proxy | `settings.proxy` | Allowing other devices; the local CA |
| What Claude chat is sent (Settings → Privacy) | `settings.aiPrompt`, `settings.chat` | Turning it on |
| MCP server (Claude Code, Claude Desktop …) | — | Switching it on, its token, allowing changes |
| Theme, zoom, layout, left bar, status bar, editor | `settings` | |
| Maven settings file, JDK, terminal, local history, vaults, Morning page, Whisper | `settings` | |
| Test plans, meeting notes, test coverage, Swagger viewer | `settings` | |
| Collection runner, load test, mock server, compare | Nothing to save: chosen when you run them | |

Live state isn't configuration and isn't in the file: History, open tabs, running tasks, proxy
traffic and cached tokens. A [full backup](#7-back-up-and-restore-everything) can carry History.

## 3. Reference

### Shape at a glance

```jsonc
{
  "version": 1,
  "project": { "name": "Orders", "auth": { "type": "bearer", "token": "{{token}}" } },
  "tokenSources": [ { "name": "Orders client", "url": "{{authUrl}}/oauth/token",
    "body": { "type": "form", "fields": { "grant_type": "client_credentials", "client_id": "{{clientId}}", "client_secret": "{{clientSecret}}" } } } ],
  "environments": [
    { "name": "local", "active": true, "variables": { "baseUrl": "http://localhost:8080", "token": { "secret": true } } },
    { "name": "staging", "variables": { "baseUrl": "https://staging.example.com", "clientSecret": { "secret": true } } }
  ],
  "folders": [
    { "name": "Orders", "requests": [
      { "name": "List orders", "url": "{{baseUrl}}/orders", "query": { "status": "OPEN" }, "operation": "GET /orders", "assertions": ["status === 200"] },
      { "name": "Create order", "method": "POST", "url": "{{baseUrl}}/orders",
        "json": { "sku": "ABC-1", "qty": 1 }, "extract": { "id": "orderId" }, "assertions": ["status === 201"] }
    ] }
  ],
  "features": [ { "name": "ORD-42 partial refunds", "branch": "feature/ORD-42", "requests": ["Orders/Create order"] } ],
  "specs": ["src/main/resources/openapi.yaml"],
  "tasks": [ { "name": "orders-service", "command": "./mvnw spring-boot:run", "readyLog": "Started .*Application" } ],
  "logSources": [ { "name": "access log", "type": "file", "path": "logs/access.log" } ],
  "notes": [ { "title": "How to run", "body": "Start **orders-service** first." } ],
  "accounts": [ { "label": "Admin", "user": "admin@example.com", "env": "local" } ],
  "settings": { "otel": { "autoStart": true } }
}
```

Top-level keys: `version` (always `1`), `project`, `tokenSources`, `environments`, `folders`,
`requests` (at the project root), `features`, `specs`, `fakeServices`, `fakeScenarios`, `tasks`, `logSources`, `databases`, `queries`,
`preflights`, `dbSnapshots`, `changelogs`, `localAws`, `pipelines`, `schedules`, `alerts`, `notes`, `todos`, `epics`, `accounts`
and `settings`. All are optional.

### `project`

| Field | Meaning |
|---|---|
| `name` | Matches an existing project, or names the new one. |
| `auth` | Inherited by folders and requests whose auth is `"inherit"`. See [auth](#auth). |
| `correlation` | Add `X-Request-Id` and W3C `traceparent` to every send (default `true`). |
| `traceUrl` | Trace viewer link, with `{traceId}` and `{requestId}`, e.g. `http://localhost:16686/trace/{traceId}`. |
| `cookies` | Cookies by site: `{ "api.example.com": "a=1; b=2" }`. `.example.com` includes its subdomains. A plain `"a=1; b=2"` works when all the project's requests go to one host. Usually left out: responses and *Use session* fill the jar. |
| `scripts` | `{ "pre": "…", "post": "…" }`, run before every request's own scripts. |
| `repoDir`, `repoSync` | Folder for request files (default `api-requests`), and whether to keep them in sync. |
| `actuatorBase` | Spring Boot Actuator base URL, e.g. `{{baseUrl}}/actuator` or `http://localhost:8081/manage`. |
| `aws` | `{ "region": "eu-west-1", "queue": "nightly", "jobName": "orders-", "closeMinutes": 60, "logGroups": ["/ecs/orders"], "s3Places": ["shop-exports/orders/"], "sqsQueues": ["orders-export"], "dynamoTables": ["shop-orders"] }`: the queue and the start of the job names on the AWS Batch page, how many minutes before or after a run a scheduled start counts as close (default 60), and the log groups, buckets or folders, queues and tables kept on the CloudWatch logs, S3 files, SQS queues and DynamoDB pages. `profile` names a profile in each person's own `~/.aws` files. Never put credentials here. `signIn` is how you sign in: `profile` (meant when there is a `profile`), `pasted` or `env`; an export leaves it out. |
| `logWatch` | `{ "levels": true, "patterns": ["Timeout", "/payment .* failed/i"], "notify": true }`. `levels` flags ERROR / FATAL; patterns are text or `/regex/flags`. |
| `timeline` | `{ "queries": [{ "query": "Pet events", "time": "created_at", "title": "type" }], "databaseZone": "utc" }`. Saved queries that use `{{recordId}}`, with the column that says when and the one that says what. `databaseZone` and `logZone` say what times without a zone mean: `local` (default) or `utc`. Log lines are found with `logScan.idPattern`, or by the id as a separate word. |
| `reach` | `{ "addresses": [{ "host": "local" }, { "host": "*.test.example.com", "port": 443, "note": "Test servers" }], "gotPast": "stop", "newRuns": true }`. What tasks and pipeline steps with `onlyListed` can connect to. `local` is this computer; without a `port`, any. A task with `localAws` also reaches its own stand-in. `addresses` replace the ones it has. `gotPast` is what happens when a program that couldn't be blocked connects elsewhere: `stop` ends the run (default), `report` only says so. `newRuns`: new tasks and steps are limited too. |
| `logScan` | `{ "packages": ["com.example.pets"], "idPattern": "pet[ =](\\d+)", "query": "One pet" }`, all optional. Groups a log's errors by cause. `packages` is the project's own code. `idPattern` is a regular expression whose first group is a record's id, and `query` a saved query that looks one up as `{{recordId}}`. |
| `jobCauses` | `[{ "job": "nightly-export", "idPattern": "order=(\\d+)", "query": "Order by id", "changed": "updated_at", "findBy": "tag" }]`: what *Find the cause* reads for each job name (without a date or id at its end). `idPattern` and `query` default to those of `logScan`. `changed` is the column that says when a row changed. `findBy` is `tag` (the image's tag is a git tag), `id` (it holds a commit id), `build` (it holds a GitLab build number) or `time`. With `build`, `buildNumber` is `iid` (the pipeline's number in its project, the default), `id` (the pipeline's ID) or `job` (the ID of the job that built the image), and `buildPattern` a regular expression whose first group is the number; without it, the last number in the tag is taken. `codeFolder` is the folder of its code when it isn't the project's; an export leaves it out. |
| `dashboard` | `[{ "show": "schedule", "width": 8 }, { "show": "query", "query": "Orders not exported", "as": "number", "limit": { "above": 100 } }]`: the panels in order, in place of the ones it has. `show` is a built-in panel, or `query`, `logs` (with `log`), `requests` (with `folder`) or `task` (with `task`). `width` counts twelfths. |
| `settingsCheck` | `{ "service": "orders", "environments": [{ "name": "Test", "profiles": ["test"], "database": "orders-db" }], "meantToDiffer": ["spring.datasource.url"] }`: what the Settings check page compares. Also `codeFolder`, `table`, `nameColumn`, `valueColumn`, `where`, `order` and `hide`, and a `file` for an environment. |
| `releaseCheck` | `{ "releases": ["release/*", "ship-*"], "settingsFiles": ["config/*.yml"] }`, both optional: which branches are releases, and more files with settings than Spring's own and `.env`. |
| `springQueries` | `{ "folder": "service", "database": "orders-db" }`: the compiled project and the connection for running a Spring `@Query`. |
| `noteDatabases` | `{ "/notes/Orders.md": "orders-db" }`: the connection that the queries in a note run on. This computer's own: an export leaves it out. |
| `tests` | `{ "command": "./mvnw test" }` or `{ "pipeline": "Checks" }`: what the Tests step of a ticket runs. |
| `gitlab` | `{ "server": "https://gitlab.example.com", "project": "shop/orders" }`, when the code folder's remote doesn't say it. |
| `docsUrl` | Where the project's documentation is. |

### `environments[]`

| Field | Meaning |
|---|---|
| `name` | Required; the match key. |
| `active` | Make this the active environment. |
| `variables` | `name → value`. `{ "secret": true }` creates the variable empty, or keeps the value already typed in. `{ "value": "…", "enabled": false }` keeps it switched off. |
| `loginUrls` | `label → URL` for the Session toolbar's Login picker. |
| `network` | `caFile`, `insecure` (skip verification), `certFile` + `keyFile` or `pfxFile` (client certificate), `proxy` (`http://[user:pass@]host:port`), `http2`. Paths may be relative. |

### Auth

Auth goes on the project, a folder or a request:

- `"inherit"`: the default. Takes the folder's auth, then the project's.
- `"none"`.
- `{ "type": "bearer", "token": "{{token}}" }`.
- `{ "type": "basic", "user": "…", "pass": "{{password}}" }`.
- `{ "type": "apikey", "name": "X-API-Key", "token": "{{apiKey}}", "in": "header" }`: `in` is `header` or `query`.
- `{ "type": "aws", "user": "{{accessKeyId}}", "pass": "{{secretAccessKey}}", "token": "{{sessionToken}}", "region": "eu-west-1", "service": "execute-api" }`:
  AWS Signature Version 4. Leave out `token` for permanent keys, and `region` and `service` when the address names them.
- `{ "type": "digest", "user": "…", "pass": "{{password}}" }`.
- `{ "type": "ntlm", "user": "…", "pass": "{{password}}", "domain": "CORP" }`: `domain` is optional.
- `{ "type": "token", "source": "<token source name>" }`: fetched before sending, cached until it
  expires, and fetched again after a 401.

### `tokenSources[]`

These are global to the app and matched by name.

| Field | Meaning |
|---|---|
| `name` | Required; what `auth.source` refers to. |
| `method`, `url`, `headers` | The token request. |
| `body` / `json` | As for requests. E.g. `{ "type": "form", "fields": { "grant_type": "client_credentials", "client_id": "{{clientId}}", "client_secret": "{{clientSecret}}" } }`. |
| `tokenPath` | Where the token is in the response (default `access_token`), e.g. `data.token`. |
| `signIn` | Sign in through the browser instead (OAuth 2.0 authorization code with PKCE). `url` is then the token URL, and `method`, `headers` and `body` are not used. |

`signIn` takes `authUrl` and `clientId` (both required), `clientSecret` (a `{{variable}}`, only for
confidential clients), `scope`, `redirectUri` (default `http://localhost:8976/callback`), `clientAuth`
(`body` or `basic`) and `params` (extra sign-in parameters, e.g. `{ "audience": "…" }`):

```json
{ "name": "Orders sign-in", "url": "{{authUrl}}/oauth/token",
  "signIn": { "authUrl": "{{authUrl}}/authorize", "clientId": "{{clientId}}", "scope": "openid orders.read" } }
```

Their `{{variables}}` come from the active environment of the project that uses them.

### Requests (`folders[].requests[]` and `requests[]`)

| Field | Meaning |
|---|---|
| `name` | Required; unique within its folder (it's the match key). |
| `kind` | `http` (default), `ws` (WebSocket), `sse` (Server-Sent Events), `graphql`, `grpc`. |
| `method` | `GET` (default), `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`. |
| `url` | With `{{variables}}`. gRPC uses `grpc://host:port` (plaintext) or `grpcs://host:port` (TLS). |
| `query` | An object appended to the URL's query string. |
| `headers` | `name → value`, or `{ "value": "…", "enabled": false }` for a header that's kept but switched off. |
| `json` / `body` | `json`: any JSON value. `body`: a raw string, `{ "type": "form", "fields": {…} }`, a multipart body or a file body (see [file bodies](#file-bodies)). |
| `auth` | See [auth](#auth). |
| `assertions` | JS expressions over `status` and `body` (parsed JSON), e.g. `"body.items.length > 0"`. |
| `extract` | After a successful send, copy a value: `{ "data.token": "bearer", "items.0.id": "itemId", "header.x-trace": "traceId" }`. |
| `scripts` | `{ "pre": "…", "post": "…" }`. JavaScript; see *Scripts* in the README. |
| `timeoutSec`, `followRedirects` | Per-request options (defaults 60 and `true`). |
| `operation` | The spec operation to check against: `"GET /pets/{petId}"` (as written in the spec) or an `operationId`. It is linked once the project's specs are attached. |
| `snapshot` | The expected response for snapshot tests: `{ "status": 200, "json": {…}, "ignore": ["updatedAt", "$.items[*].id"] }`. Use `body` instead of `json` for text. `ignore` on its own updates a snapshot saved in the app. |
| `graphql` | `{ "query": "query { … }", "variables": { … } }` (with `kind: "graphql"`). For a subscription, optionally add `"subscription": { "over": "ws", "url": "wss://…", "connectionParams": { … } }`: `over` is `ws` (default) or `sse`, and `url` is only needed when it differs from the request's. |
| `ws` | `{ "message": … }`, the message to send after connecting (with `kind: "ws"`). |
| `grpc` | `{ "proto": "proto/orders.proto", "includeDirs": ["proto"], "service": "orders.v1.OrderService", "method": "GetOrder", "message": { … } }` (with `kind: "grpc"`). Use an array message for client streaming. With `"proto": ""` the app asks the server for the method instead, which needs gRPC reflection turned on there. |

`folders[]` entries take `name`, `auth` and `requests`.

### `features[]`

Fields: `name`, `branch`, `notes`, `done` and `requests`. `requests` lists `"Folder/Request"` or
`"Request"` names, which may be requests already in the project. Feature groups show in the
sidebar's **Current** view.

### `specs[]`

Paths relative to the code folder, or `http(s)` URLs such as a running app's `/v3/api-docs`. Each
is read and stored when the file is applied.

### `fakeServices[]`, `fakeScenarios[]`

Stand-ins for the services your code calls, and named sets of faults for them:

```json
{
  "fakeServices": [
    { "name": "payments", "port": 9101, "responses": [
      { "method": "GET", "path": "/payments/{id}", "json": { "id": 1, "state": "paid" } },
      { "method": "GET", "path": "/payments/{id}", "status": 503, "json": { "error": "try later" } }
    ] },
    { "name": "documents", "port": 9102, "spec": "docs/documents.yaml" }
  ],
  "fakeScenarios": [{ "name": "Payments slow, documents failing", "rules": [
    { "service": "payments", "delayMs": 5000 },
    { "service": "documents", "route": "POST /documents", "answer": "503", "first": 2 },
    { "service": "payments", "route": "GET /payments/{id}", "answer": "503", "when": [{ "from": "path", "name": "id", "value": "2" }] }
  ] }]
}
```

| Field | Meaning |
|---|---|
| `port` | Give one, so your code can be pointed at `http://127.0.0.1:<port>`. |
| `spec` | One of `specs[]`, as written there. Its examples answer every route without a response of its own. |
| `responses[]` | `method` (default `GET`), `path`, `status` (default 200), and `json` or `body` with `contentType`. List a route again with another status to set what a scenario sends for that status. |
| `rules[]` | `service`, and `route` as `"METHOD /path"`; without a route, every other one. |
| `answer` | A status, `empty` (no body), `drop` (the connection closes) or `hang` (no answer). Without it, the usual answer. |
| `delayMs`, `percent`, `first` | How long to wait first, the share of calls it applies to, and only the first N calls to each address. |
| `when[]` | On a response or a rule: only for requests that meet all of these. `from` is `path` (a `{part}`), `query`, `header`, `body` (a field of a JSON or form body, such as `customer.id` or `items[*].id`) or `text` (the whole body); `name` says which one; `op` is `is` (default), `not`, `in` (a comma-separated list), `contains`, `matches` (a regular expression), `more`, `less`, `there` or `missing`; then `value`. One with conditions goes before one without. |

They answer on that computer only. Use made-up responses, since the file is shared.

### `localAws`

A stand-in for AWS on each person's own computer, and what is created in it at each start:

```json
{ "localAws": { "program": "floci", "port": 4566, "region": "us-east-1", "create": [
  { "kind": "queue", "name": "orders-new-dead" },
  { "kind": "queue", "name": "orders-new", "deadLetter": "orders-new-dead", "tries": 3, "file": "test-data/orders.json" },
  { "kind": "table", "name": "customers", "key": "customerId", "file": "test-data/customers.json" },
  { "kind": "bucket", "name": "invoices", "folder": "test-data/invoices" },
  { "kind": "secret", "name": "orders/database" },
  { "kind": "parameter", "name": "/orders/batch-size", "value": "200" },
  { "kind": "topic", "name": "order-events", "queues": ["orders-new"] }
] } }
```

| Field | Meaning |
|---|---|
| `program` | `floci` (default), `moto`, or `running`: one that runs already, with its `address` on this computer. Each person chooses where the program is in the app. |
| `port`, `region`, `keep` | Default `4566` and `us-east-1`. With `keep`, Floci keeps what is in it when it stops. |
| `create[]` | `kind` and `name`. One with the same kind and name is changed, and the others stay. |
| `file` | A queue's messages or a table's items: a JSON list, or one JSON value a line. Files and folders are relative to the code folder and must be inside it. |
| `key`, `keyType`, `sort`, `sortType` | A table's keys. The types are `S` (text, default), `N` (number) and `B` (binary). |
| `secure` | A parameter that is a secure string. The value of one, and of a secret, is never in this file: each person enters a made-up one in the app, or gets one. |

### `tasks[]`

| Field | Meaning |
|---|---|
| `name`, `command` | e.g. `./mvnw spring-boot:run`, `./gradlew bootRun`, `java -jar target/app.jar`. On Windows, `./mvnw` and `./gradlew` run `mvnw.cmd` / `gradlew.bat`, so one file works for everyone. |
| `label`, `tags` | What it is for, in a few words, and a list of tags such as `["smoke"]`. Claude can run a task by its name, or all with a tag. |
| `cwd` | Working folder, relative to the code folder. |
| `javaHome`, `profile`, `jvmOpts` | JDK, Spring profile(s), JVM options. |
| `mavenSettings` | The `settings.xml` its `mvn` / `./mvnw` calls run with, relative to the code folder (`~` is the home folder). Leave it out to use the one each person chose in the app's Settings, or Maven's own. |
| `env` | Environment variables. |
| `readyLog` / `readyUrl` | Ready when a log line matches the regex, or the URL answers below 400. |
| `waitForReady` | Hold sends until the task is ready (default `true`). |
| `localAws` | Its AWS calls go to the project's stand-in, which is started first (default `false`); see below. |
| `preflight` | Name of a check in `preflights[]` that must pass before the task starts or restarts. `""` removes it. |
| `totals` | Numbers in its log that a run is judged by, besides its exit code; see below. `[]` removes them. |
| `onlyListed` | It can connect only to the addresses in `project.reach` (default: as `newRuns` there says for a new task). |
| `record` | Keep each run (default `false`); see below. |
| `snapshots` | Name of a set in `dbSnapshots[]` to take before and after each recorded run. `""` removes it. |
| `repeat` | `{ "options": [{ "name": "More threads", "env": { "THREADS": "8" } }], "times": 3 }`: what **Repeat…** compares with the task as it is. An option can have `command` and `jvmOpts` (both added to the task's own), `profile` and `env`. Also `order`, `onFail`, `limitMin`, `reset` and `snapshots`. Nothing starts before you press the button. |

A job can end with exit code 0 though some records failed. `totals` says where its log has the numbers and what they have to be:

```json
{ "name": "Export", "command": "java -jar target/export.jar", "totals": [
  { "find": "failed" },
  { "find": "{n} records read", "op": "atLeast", "limit": 1000, "take": "sum" }
] }
```

| `totals[]` | Meaning |
|---|---|
| `find` | Text right before the number (`failed` reads `failed=13` and `failed: 13`), text with `{n}` where the number stands, or a `/regex/` whose first group is the number. |
| `op`, `limit` | `atMost` (default), `equals` or `atLeast`, and a number (default `0`). |
| `take` | `last`: the last one in the log (default). `sum`: all of them added up. |
| `need` | The run also fails when the number never comes (default `true`). |

They are checked when the job ends by itself, not when you stop it. Up to 20 per task.

A recorded run keeps the command, profile, JVM options, environment variables, git commit, preflight result, log and exit
code. With `snapshots`, the task starts only once the snapshot before it is saved, and the one after it is taken when the
process ends, however it ends. That suits a job that exits, not a service that stays up. Any two runs of the project can be
compared in **Tasks & logs → Runs**. Runs stay on that computer, encrypted when the app encrypts its secrets, and are never
in this file, an export or a backup. Known secrets are removed from them, but a log can still hold personal data. A log over
100 MB keeps its start and its last lines.

### `databases[]`, `queries[]`, `preflights[]`, `dbSnapshots[]`

Read-only Postgres queries, and checks that must pass before a task starts:

```json
{
  "databases": [{ "name": "testdb", "host": "db.example.com", "database": "jobs", "schema": "app", "user": "reader" }],
  "queries": [
    { "name": "Rows waiting", "database": "testdb", "sql": ["SELECT count(*) FROM job", "WHERE status = 'N'"] },
    { "name": "Send flag", "database": "testdb", "sql": "SELECT env, value FROM flag WHERE name = 'send'" }
  ],
  "preflights": [{ "name": "Safe to run", "database": "testdb", "rules": [
    { "name": "Only the test rows", "query": "Rows waiting", "op": "atMost", "value": 100 },
    { "name": "Email is off", "query": "Send flag", "column": "value", "op": "equals", "value": "N" }
  ] }],
  "tasks": [{ "name": "process", "command": "./mvnw spring-boot:run", "preflight": "Safe to run" }]
}
```

| `databases[]` | Meaning |
|---|---|
| `host`, `port`, `database`, `user` | Where to connect. Use a login with read-only rights. |
| `schema` | Required. A run stops if the server reports another database or the schema is missing. |
| `passwordCommand` | Prints the password, e.g. `aws rds generate-db-auth-token …`. Otherwise each person saves theirs in the app; a `password` in the file is ignored. |
| `tls`, `caFile` | `verify` (default), `no-verify` or `off`; an extra trusted CA file (PEM). |

`queries[].sql` is one `SELECT`, `WITH`, `VALUES` or `TABLE` query. It runs in a read-only transaction that is
always rolled back, and a query that calls a function able to act outside it, such as `dblink_exec`, is refused. A login
with read-only rights is still the strongest guard. `{{variables}}` are sent as values, so don't put quotes around them.

Instead of `sql`, a query can have a `file`: a `.sql` file that is read again before each run.

```json
{ "name": "Daily orders", "database": "testdb", "file": "reports/daily-orders.sql", "timeoutSec": 120, "check": { "rows": "Check:", "value": "0" } }
```

| `queries[]` | Meaning |
|---|---|
| `file` | A `.sql` file, relative to the code folder. The Database page runs every query in it, each with its own result; preflight checks, pipelines and other pages need a file with one query. |
| `schemas` | For a schema that the SQL names and the connection doesn't use: `{ "shop_prod": "swap" }` reads the connection's schema instead, `"keep"` reads it as written. Without it, a file that names one other schema is swapped, and anything else is kept. The page shows which. |
| `timeoutSec` | How long each query may take on the Database page, at most 900. Default 30. |
| `check` | In the report view, the rows whose name starts with `rows` should have `value` (default `0`); other values are marked. |

| `preflights[].rules[]` | Meaning |
|---|---|
| `query`, `column` | The saved query, and the column to test (default: the first). |
| `op`, `value` | `equals` / `oneOf` (comma separated): every row must match. `atMost` / `atLeast`: one row, a number. `noRows`: finds nothing. `show`: only lists what it finds. |
| `level` | `block` (default) or `warn`. For a rule with `aws` `schedule` the default is `warn`. |
| `allowOverride` | A blocked rule can be overridden by typing the connection's name, or the job queue's for a rule about AWS. |

A rule with `aws` instead of `query` is about AWS Batch. It signs in as `project.aws` says, or as each person does on the AWS Batch page, and only reads:

```json
{ "name": "Safe to export", "queue": "nightly-jobs", "jobDefinition": "orders-export", "rules": [
  { "name": "The queue is on", "aws": "queue" },
  { "name": "Its compute is healthy", "aws": "compute", "some": "warn" },
  { "name": "The job version is in place", "aws": "version", "op": "number", "value": "{{jobVersion}}" },
  { "name": "No scheduled run is close", "aws": "schedule", "value": "60" }
] }
```

| `aws` | Passes when |
|---|---|
| `queue` | The check's `queue` is on and valid. |
| `compute` | All of the queue's compute environments are on, valid and allowed more than 0 vCPUs; one that is being updated doesn't count. When only some are, `some` says what happens: `warn` (default), `block` or `pass`. It can't be overridden. |
| `version` | The newest active version of the check's `jobDefinition`, which a job gets when it names no version, has the number in `value` (`op` `number`, the default) or an image with that tag (`image`). |
| `schedule` | AWS doesn't start the check's `jobDefinition` within `value` minutes (default 60) or before a run started now would usually end, and no run of it is going. Reads EventBridge Scheduler and EventBridge rules. With `warn`, it also warns when that can't be told. |

`queue`, `jobDefinition` and `value` may use `{{variables}}`. A check can have rules of both kinds, and needs `database` only for those with a `query`.

A rule that can't be judged (SQL error, no rows, `NULL`, not a number, AWS that doesn't answer or refuses, a sign-in that has expired) always blocks, except `schedule` with `warn`. A passed check is good for one
start of that task, unchanged, within two minutes. Applying a file that changes a connection, query, rule, changelog, snapshot set
or a task's `preflight`, `localAws`, `totals`, `onlyListed`, `record` or `snapshots`, or `project.reach`, lists it for review first.

A Liquibase changelog shows which of its changesets have run on a database and which haven't. It only reads:

```json
"changelogs": [{ "name": "Jobs changelog", "database": "testdb",
  "file": "src/main/resources/db/changelog/db.changelog-master.yaml", "contexts": "prod" }]
```

| `changelogs[]` | Meaning |
|---|---|
| `file` | The main changelog, relative to the code folder. XML, YAML, JSON, formatted SQL and Groovy are read, with their includes. A Groovy file is read without running it: changes its code makes, such as in a loop, aren't listed, and a note says on which lines. |
| `contexts`, `labels` | The contexts and label filter Liquibase is given (for Spring Boot, `spring.liquibase.contexts` and `label-filter`). They decide what shows as skipped. |
| `table` | Only when it isn't `databasechangelog` in the connection's schema, e.g. `liquibase.databasechangelog`. |

A schema comparison shows which tables, columns, indexes and constraints differ between two connections. With a changelog,
it also says which Liquibase change explains a difference. It only reads the structure:

```json
"schemaComparisons": [{ "name": "Test and preprod", "database": "testdb", "against": "preproddb",
  "changelog": "Jobs changelog", "ignore": ["tmp_*"] }]
```

A permissions check shows what a role may do with each table, view and sequence, side by side for two to eight connections, and what it lacks in one
that it has in another. `role` is the login your service uses; left out, it is the connection's own:

```json
"permissionChecks": [{ "name": "Orders service login", "ignore": ["tmp_*"], "environments": [
  { "database": "testdb", "role": "orders_app" }, { "database": "preproddb", "role": "orders_app" }
] }]
```

A snapshot set saves the rows of several queries at one moment, to compare before and after a job:

```json
"dbSnapshots": [{ "name": "Job rows", "database": "testdb", "queries": [
  { "query": "All jobs", "keys": ["id"], "ignore": ["updated_at"] }
] }]
```

`keys` are the columns that together identify a row; changes in `ignore` columns don't count. Repeated or empty keys,
different columns and results over 50,000 rows are errors, and no rows on both sides is reported as nothing compared.

Add `"against": "New jobs"` to a query to compare its rows with another query's, for a new version of a job that writes to
another table. Every snapshot saves both. Rows are matched by the same `keys`, and both queries must return the same column
names, so rename them with `AS` where they differ. Values are compared as text: cast them if the column types differ.

The saved rows stay on that computer, encrypted when the app encrypts its secrets, and are never in this file, an export
or a backup.

### `logSources[]`

| `type` | Fields |
|---|---|
| `file` (default) | `path`: a log file on this computer, relative to the code folder. `*` patterns and `.gz` files are searched. |
| `command` | `command`: any command whose output is the log. Live filter only; it can't be searched. |
| `ssh` | `ssh: { host, user, port, identityFile, paths }`. Uses your ssh keys, agent and `~/.ssh/config`, never a password. `paths` is comma separated, e.g. `/var/log/app/*.log`. |
| `kubernetes` | `kubernetes: { context, namespace, target, selector, container }`. `target` is e.g. `deployment/orders`; `selector` is e.g. `app=orders`. |
| `docker` | `docker: { container }`. |

### `pipelines[]`

Steps that run one after another from **Tasks & logs**. A step that fails stops the pipeline, unless its `onFail` is `"go"`:

```json
"pipelines": [{ "name": "Check the export", "steps": [
  { "type": "logs", "name": "No errors", "log": "orders-service" },
  { "type": "script", "file": "scripts/load-orders.sh", "args": "--count 50" },
  { "type": "script", "file": "scripts/check-orders.sh", "args": "after", "database": "Orders test", "env": ["REPORT_DIR=reports", "API_KEY={{apiKey}}"], "warnCodes": "1" },
  { "type": "tests", "command": "./mvnw test -Dtest=ExportTest", "onFail": "go" },
  { "type": "logs", "mode": "wait", "log": "orders.log", "text": "Export finished", "timeoutSec": 120 },
  { "type": "db", "query": "Orders not exported", "op": "atMost", "value": 0 },
  { "type": "requests", "folder": "Orders" }
] }]
```

A pipeline can have a `label` and `tags`, as a task can.

| `type` | Fields |
|---|---|
| `script` | `file` (a `.sh` file, relative to the code folder), `args`, `cwd`, `shell`. On Windows it runs in Git Bash. Passes with exit code 0. More below. |
| `tests` | `command`, `cwd`. Passes with exit code 0. `./mvnw` and `./gradlew` work on Windows too, as in `tasks[]`. |
| `requests` | `folder`: a folder of requests; without it, the whole project. |
| `db` | `query`, `column`, `op` and `value`, as in a preflight rule; `database` when it isn't the query's own. The database is only read. |
| `compare` | Passes when two tables have the same rows. `database`, `left` and `right` (as `table` or `schema.table`), and `keys`: the columns that rows are matched by. `where`: a condition on both, such as `order_id in ({{orderIds}})`, where the variable can be a list with commas. `ignore`: columns left out. `rows`: how many each should have; without it, any number but none. With `of` `queries`, it compares the saved queries `query` and `against`. The database is only read. |
| `logs` | `log`: a task or a log source. `mode` `watch` (default) fails when an ERROR or FATAL line (`levels`) or one with `patterns` comes while later steps run, up to the step `until`. `wait` goes on when a line with `text` came, counting lines `since` the `run` began (default) or this `step`. |
| `task` | `task`, and `wait`: `ready` (default) or `end`. `stopAfter` stops it when the pipeline ends. A task with a preflight check starts only when the check passes. |
| `batch` | `jobName`: what the name of an AWS Batch job begins with, and `queue` when it isn't the one in `aws`. `{{variables}}` work in both. You start the job; the step waits for the newest one started since the pipeline began, and passes when it has succeeded. `timeoutSec` is 14400 (4 hours) unless you set it. |
| `preflight` | `preflight`: a check in `preflights[]`. The step fails when it blocks, also where a person could override it, and passes with a warning when it only warns. |

`script` and `tests` steps can have `onlyListed`: they can connect only to the addresses in `project.reach`. A step that doesn't say keeps what it had.

A `script` step can also have:

| Field | |
|---|---|
| `env` | Variables for the script, as a list of `NAME=value` or an object. `{{variables}}` work in the values. A password has to be a `{{variable}}`, or be asked for. |
| `database` | A connection of `databases[]`. The script gets it as `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SCHEMA`, and as the `PG…` variables that `psql` reads. `PGOPTIONS` starts its sessions read-only; a script can undo that, so use a login with read-only rights. |
| `ask` | Names of variables that are typed each time the pipeline runs, such as `DB_PASSWORD`. They are never saved. A schedule can't run such a pipeline; the command line takes them from `AW_VAR_<name>`. |
| `warnCodes` | Exit codes besides 0 that pass, with a warning, such as `"1"`. |
| `failOn`, `mustSay` | Text or `/regex/i`, with commas between. The step fails when a line of its output has one of `failOn`, or when one of `mustSay` never came. |
| `totals` | Numbers in its output and their limits, as in [`tasks[].totals`](#tasks). |
| `confirm` | `true` asks before it runs. A script that starts or stops work in AWS, such as with `aws batch submit-job`, always asks. A schedule or Claude can't run a script that asks. |
| `realArg`, `dryArg` | The argument without which it only says what it would do, such as `--yes`, or the one with which it does, such as `--dry-run`. Leave them out of `args`. When the step asks, that dry run comes first, and its output is shown with the question. Only an argument that the script's own `case` handles counts, and in a script that starts work in AWS only one with such a name; otherwise the command alone is shown. |

Lines of its output such as `PASS: …`, `[WARN] …` and `FAIL: …` are counted for the step's result, or their totals (`WARN: 3 warned`) when it
prints those. A line that begins with `!!` counts as a warning. The exit code decides whether it passed; warnings show as *passed with warnings*. Nothing can be typed into a script while it
runs, so one that asks for something gets no answer.

Every step can have `name`, `onFail`, `timeoutSec` (0 for no limit) and `off`. `{{variables}}` in `args` and `command` come from the
active environment. The values are handed over as data, so nothing in them is run. Applying a file lists changed steps for review first.

### `schedules[]`

`{ "pipeline": "Check the export", "every": "days", "days": ["mon", "wed", "fri"], "at": "06:30" }`. Name a `pipeline` or a `task`.

| `every` | With |
|---|---|
| `minutes` | `minutes`, and optionally `from` and `to` (`"08:00"`) |
| `day` | `at` |
| `days` | `days` (`mon` to `sun`) and `at` |
| `cron` | `cron`, such as `"0 6 * * 1-5"` |

Optional: `on` (default `true`), `environment`, `ifRunning` (`skip` or `wait`), `ifMissed` (`run` or `skip`) and `tellMe` (`fail`, `always` or `never`).
The second schedule of the same pipeline or task in a file is matched with the second one in the app.

### `alerts[]`

- `{ "batch": "nightly", "jobs": "orders-" }`: failed jobs in an AWS Batch queue whose name starts with `jobs` (every job without it).
- `{ "gitlab": "https://gitlab.example.com", "project": "shop/orders", "branch": "main", "onlyMine": true }`: failed GitLab pipelines.
  `branch` and `onlyMine` are optional. It starts once the server's token is entered.

`"on": false` turns one off.

### `todos[]`

`{ "text": "Renew the certificate", "tickets": ["US123"], "done": false }`. There is one list for the whole app.

### `epics[]`

`{ "name": "Refunds", "rally": "F210", "stories": ["US1042", { "repository": "/code/orders", "branch": "spike" }] }`: the epics of the Story changes page,
one list for the whole app. A story is in one epic at a time.

### `notes[]`

Fields: `title` (the match key), `body` (Markdown), `tags` and `global`. A note belongs to this
project unless `"global": true`.

### `accounts[]`

Session toolbar test accounts: `label`, `user` and `env` (the environment name; empty means every
environment). They are matched by label and environment, and only new ones are added. Each person
enters the password and TOTP secret in **Session → Creds**.

### `settings`

These are app-wide and apply to every project.

| Field | Meaning |
|---|---|
| `theme`, `zoom`, `editorWrap` | `system` / `dark` / `light`; 0.7 to 1.6; wrap long lines in editors. |
| `leftBar` | `{ "order": [], "hidden": ["audio"], "pinned": ["pipelines"] }`: the pages in the left bar, by name. |
| `statusBar` | `{ "performance": true }`: processor, memory, disk and network. |
| `layout` | `{ "split": "row" \| "column", "sideOpen": true, "session": true, "projectOrder": "used" \| "name" \| "added" }`. `projectOrder` is the order of the Projects page. |
| `otel` | `{ "autoStart": true, "httpPort": 4318, "grpcPort": 4317 }`: the local OpenTelemetry receiver. |
| `proxy` | `{ "port": 8899, "decryptHttps": true, "insecureUpstream": false, "toHistory": true, "breakpoints": ["POST /api/orders"] }`. |
| `mavenSettings` | Maven's `settings.xml`, for tasks that don't name their own. |
| `jdkHome` | The folder of a JDK, for the thread dumps of the *Why it hangs* page. |
| `terminal` | `{ "shell": "pwsh" }`. |
| `localHistory` | `{ "on": true, "days": 30 }`: older versions of files you edit. |
| `cleanup` | `{ "runs": { "last": 30, "days": 90 }, "pipelines": { "last": 30 }, "snapshots": {} }`: how many recorded runs of each task, runs of each pipeline and snapshots of each set automatic cleanup keeps, and for how many days. Without `last` all stay, without `days` at any age. New limits wait on the *Stored data* page until you have seen what they would delete; it is also turned on and off there. |
| `files` | `{ "autoSave": true, "markdown": "live", "scrollSpeed": 2 }`. `markdown` is `live`, `source` or `read`. |
| `morning` | `{ "auto": true, "since": "evening", "every": false, "hidden": [] }`: the Morning page. |
| `projectCommands` | `{ "everyProject": true }`: show the commands of every project. |
| `copyFolders` | Folders in which the app also looks for clones. |
| `vaults` | Obsidian vaults: `["C:/notes", { "path": "D:/work", "name": "Work" }]`. |
| `testPlan` | `{ "folder": "QA", "name": "{{id}} test plan", "format": "Templates/Plan.md", "useFormat": true }`: where QA test plans are saved in the vault, and the note they are written like. |
| `meetingNotes` | `{ "folder": "Meetings" }`: where notes of a meeting are saved in the vault. |
| `coverage` | `{ "/code/orders": "./mvnw verify" }`: the command that runs the tests with coverage, for each code folder. |
| `swaggerDocs` | `["https://petstore.example.com/openapi.json"]`: documents opened in the Swagger viewer only to read. New ones are read when the setup is applied. |
| `servers` | `[{ "type": "gitlab", "url": "https://gitlab.example.com" }]`, or `"type": "rally"`. Optional: `caFile` and `proxy`. Nothing is contacted before the token is entered. |
| `rally` | `{ "mine": true }`, and the workspace, team and ticket page as the app writes them. |
| `audio` | `{ "device": "", "baud": "fast", "meetings": { "device": "", "microphone": true, "computer": true }, "whisper": { "kind": "", "program": "", "model": "", "url": "", "language": "" } }`. `baud` is the speed of text played as sound: `"fast"`, or `audiomodem.py`'s 50, 100, 200 or 400. `meetings` is what a recorded meeting takes. |
| `localAws` | `{ "floci": "…", "python": "…" }`: where the programs for local AWS are. |
| `chat` | `{ "profile": "work", "region": "eu-west-1", "address": "", "model": "", "caFile": "", "filesDir": "" }`: the connection of Claude chat. |
| `knowledge` | `{ "leaveOut": ["/private"] }`: folders whose sessions the Knowledge page leaves out. |
| `aiPrompt` | What Claude chat is told about a response or the login page, and extra `instructions`. See Settings → Privacy. It doesn't turn the chat on. |

## 4. Recipes

- **Add an environment.** Append to `environments` with a `name` and `variables`. Add
  `"active": true` to switch to it.
- **Create requests for these endpoints.** Add one entry per endpoint under a folder, with URLs
  built from `{{baseUrl}}`. If the service has an OpenAPI spec, list it under `specs` and give each
  request an `operation`, so it's checked against the spec. Or let the user run *Create requests…*
  on the spec.
- **Group them under a feature.** Add `features: [{ "name": "<ticket> <title>", "requests":
  ["Folder/Request", …] }]`.
- **Log in once, then use the token.** Add a login request with `"auth": "none"` and
  `"extract": { "access_token": "token" }`, and give the project
  `"auth": { "type": "bearer", "token": "{{token}}" }`.
- **OAuth client credentials or a password grant.** Add a `tokenSources` entry whose secrets are
  `{{variables}}` marked `{ "secret": true }` in each environment. Then set
  `"auth": { "type": "token", "source": "<name>" }` on the project or a folder.
- **Run the service locally.** Add a `tasks` entry with the start command and a `readyLog` regex or
  `readyUrl`. Add `logSources` for its log files. Sends wait for the task to be ready, and each
  response's **Logs** tab shows the lines that carry its `X-Request-Id` / `traceparent`.
- **Follow logs where they live.** Add `ssh`, `kubernetes` or `docker` log sources, and
  `project.logWatch` patterns for the failures you care about.
- **Guard a response shape.** Add a `snapshot` with the expected `json` and `ignore` volatile fields.
  The runner then fails on any other difference.
- **Internal environments with company certificates.** Set `environments[].network.caFile` (and a
  client certificate for mTLS) with paths relative to the code folder.
- **Give an AI assistant the setup task.** Point it at this file and the schema, and ask it to write
  `api-client.json`. Then use **Project → Apply api-client.json**. It never has to touch `db.json`.

### File bodies

A multipart body has text and file parts. `fields` is an object, or a list of
`{ "name", "value" | "file", "type"?, "enabled"? }` when a name repeats (several files under one name):

```json
"body": { "type": "multipart", "fields": {
  "title": "Holiday",
  "photo": { "file": "test-data/beach.jpg", "type": "image/jpeg" },
  "draft": { "value": "true", "enabled": false } } }
```

A file body sends one file as the whole request body; its Content-Type comes from the extension
unless the request sets one:

```json
"body": { "type": "binary", "file": "test-data/upload.pdf" }
```

File paths must be relative to the code folder, with no `..`. Any other path is left out with a
warning, unless the request already uses that same file, so a file can't make the app send what it
likes from your computer. A file outside the code folder that you chose in the app is exported with a
warning, since it won't exist on other machines.

## 5. Export a project as `api-client.json`

**Project → Export as api-client.json…** writes the selected project's current setup in this
format. Commit it so others can apply it, or use it as a starting point. The export:

- **contains no secret values.** Secret variables become `{ "secret": true }`. Literal tokens,
  passwords and keys in auth are blanked, with a note asking you to use a `{{variable}}`. The cookie
  jar and certificate passphrases are left out;
- writes paths inside the code folder as relative paths;
- includes the token sources the project uses, its feature groups, notes, tasks and log sources;
- includes Session test accounts (label, user, environment), and optionally app settings and to-dos.

Applying an export reproduces the project. Exporting again gives the same file.

## 6. Import just some requests

**Import → Requests from an api-client.json…** reads any `api-client.json` and lists its requests
as `Folder/Request`. Tick the ones you want and they're merged into the selected project by folder
and name. Token sources those requests use come with them. Nothing else is changed: no
environments, settings or code folder.

## 7. Back up and restore everything

**Project → Back up everything…** saves one JSON file with:

- all projects: environments, folders, requests, tasks, log sources, specs linked to requests;
- feature groups, notes, token sources and app settings;
- the attached spec documents;
- Session test accounts;
- if ticked, **the files requests use**: gRPC `.proto` files with every `.proto` they import, and
  CA / client certificates and keys. Each file can be up to 10 MB, 25 MB in all;
- if ticked, **History**;
- if ticked, **secrets**: tokens, passwords, secret variables, cookie jars and test-account
  passwords. Without secrets, those values are blank in the backup and the shape is otherwise
  complete. A backup with secrets is as sensitive as the app's own data, so keep it private.

**Import → Restore from backup…** shows what the file holds and lets you pick:

- **which projects** to restore. Restored projects get new ids, and every reference follows them:
  active environment, spec links, token sources, feature groups and notes.
- **when a project with the same name exists**: keep both (the restored one is named
  "… (restored)"), or replace it (its notes are kept);
- **what else**: token sources (same name: replaced), feature groups, notes, test accounts (same
  label: updated), files, History and app settings.

Restoring never overwrites a file on disk. A file whose original path doesn't exist on this
computer is written under the app's data folder in `restored-files/`, and the restored requests
point at that copy. Files that already exist at their original path are left alone and used as
they are.

Which to use:

- **Backup:** everything, for moving to a new computer or keeping a copy.
- **`api-client.json`:** a project's setup, without secrets, to commit and share.
- **Export… (collection):** one project's requests, for this app or Postman.

## 8. Sharing requests through git: request files

Separately from `api-client.json`, the app can store a project's requests as YAML files in the code
folder. The default folder is `api-requests/`; change it in **Project settings** or with
`project.repoDir`.

- Use **Project → Save requests to repo** / **Load requests from repo…**, or turn on *Keep request
  files in sync* (`project.repoSync`). With sync on, every change is written, and a change from
  outside (e.g. `git pull`) offers **Reload**.
- Moving the project to another worktree or clone with sync on writes the files in the copy you leave, then loads those
  of the copy you move to.
- The layout is `api-requests/project.yaml` (folders and environments, without secret values) plus
  `api-requests/<folder>/<request>.request.yaml`, one file per request.
- Each file has an `id`. Keep it when editing by hand, because it is how the app matches the file
  to the request.
- Literal tokens, passwords and keys in auth are left out of the files. `{{variables}}` are kept.
- Body files (multipart file parts and file bodies) are written relative to the code folder. When
  loading, a path outside it is dropped unless the request already uses that file, and the app says
  how many were dropped.

`api-client.json` is a hand-written *setup* description. The request files are the app's own
output, kept in step with the app. Use either or both.

## 9. The app's data files (don't edit by hand)

The app keeps its data in its user-data folder:

| OS | Folder |
|---|---|
| macOS | `~/Library/Application Support/api-workbench/` |
| Windows | `%APPDATA%\api-workbench\` |
| Linux | `~/.config/api-workbench/` |

| File | Contents |
|---|---|
| `db.json` | Projects, folders, requests, environments, features, notes, to-dos, token sources and settings, including secrets (auth tokens, passwords, cookies, secret variables, certificate passphrases), stored as `{ "$secret": … }` encrypted with the operating system's protection (Windows DPAPI, macOS Keychain, Linux keyring; Settings → Privacy). Readable by your user account only. |
| `history.json` | The last 200 sends. Credentials are removed from headers, URLs and bodies (passwords, tokens, API keys, JWTs, and values the app holds as secrets), and bodies over 100 KB are truncated. |
| `chats.json` | The last 500 Claude chats, with credentials removed. Readable by your user account only. |
| `timings.json` | Each request's last 300 response times (time, status, environment id), for its response-time trend. |
| `accounts.json` | Saved logins for the Session toolbar; passwords and TOTP secrets encrypted like `db.json`'s. Readable by your user account only. |
| `specs/<id>.json` | Attached OpenAPI documents, bundled. `db.json` refers to them by id. |
| `proxy-ca/` | The intercepting proxy's local CA and its key. Readable by your user account only. |
| `restored-files/` | Files a backup restore copied here because their original path was missing. |
| `mcp.json` | While the MCP server is on (Settings → MCP server): its address and token, for the stdio bridge `bin/api-workbench-mcp.js`. Readable by your user account only; removed when the server stops. |

To move to another computer, use [Back up everything](#7-back-up-and-restore-everything) rather
than copying these files. If you do have to edit them:

- **Close the app first.** It rewrites `db.json` on every change.
- Don't commit or share these files. Their secrets are encrypted for your user account on this computer, so
  they're useless elsewhere anyway (unless encryption is off, when they're plain text). Encrypted values
  (`{ "$secret": … }`) can't be edited by hand: change secrets in the app.
- Ids link entries together:
  - `features[].requestIds`;
  - `settings.openTabs` and `settings.tabHistory` (`r:` and the request's id);
  - `request.spec.specId`;
  - `auth.sourceId`;
  - `project.activeEnv`.

  Keep ids unique, and update the references when you change them.
- Don't create or edit `specs/` files. Attach specs in the app (Specs page) or through
  `api-client.json`.

The full shape of `db.json` is documented at the top of `renderer/app/store.js`. Prefer
`api-client.json`, which the app validates and merges safely.

## 10. Checking your work

- The JSON Schema catches typos. Unknown fields aren't allowed, so `"assertion"` instead of
  `"assertions"` is rejected. The app checks the file against the schema before applying, and lists
  any problems.
- After applying, the app reports what changed and any warnings. For example: a feature that
  refers to a missing request, an unknown token source, or an `operation` no attached spec has.
- **Project → API specs → Check all requests** validates every request against the attached specs
  without sending anything.
- **Project → Run collection** sends them all, checks assertions and snapshots, and exports JUnit
  XML for CI. The command-line runner does the same without the app (next section).

## 11. Running the checks in CI

The same `api-client.json` drives a headless run, with the checks the collection runner makes
(assertions, script tests, snapshots, spec errors, HTTP status):

```bash
node bin/api-workbench.js run --config api-client.json --env staging --junit api-results.xml
```

- The file is applied in memory, specs included; the app's own data isn't needed or changed.
- Secret variables (`{ "secret": true }`) are blank in the file, so give them values from CI
  secrets as `AW_VAR_<name>` environment variables (or `--var name=value`). A secret still blank
  when the run starts gets a warning. Secret values are printed and written as `[REDACTED]`.
- Relative paths (specs, certificates, `.proto` files) resolve against the file's folder, as in the
  app.
- `--folder <name>` or `--feature <name>` runs part of it; `--data-file rows.csv` runs once per row.
- Exit code: 0 all passed, 1 something failed, 2 bad arguments or setup.

A script that starts a job itself can run a preflight check first:

```bash
AW_DB_PASSWORD=… node bin/api-workbench.js preflight "Safe to run" --config api-client.json && ./run-job.sh
```

Exit code: 0 may start; 1 a rule failed, or warned without `--allow-warnings`; 2 the check couldn't be completed. It
can't be overridden here. `AW_DB_PASSWORD` isn't needed when the connection has a `passwordCommand`. Rules about AWS use the profile
in `project.aws`, or else the script's own `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`, or `AWS_PROFILE`.

A script can also run a pipeline or a task of the file, and compare the rows of a snapshot set before and after a job:

```bash
aw() { node bin/api-workbench.js "$@" --config api-client.json; }
aw snapshot take "Job rows" --out before.json && ./run-job.sh && aw snapshot take "Job rows" --out after.json \
  && aw snapshot compare "Job rows" before.json after.json --allow added && aw pipeline "Check the export" --junit pipeline.xml
```

Exit code: 0 passed; 1 a step failed, or rows differ in a way that `--allow` doesn't name; 2 it couldn't begin, or the rows
couldn't be read or compared. More in [README → Pipelines, tasks and snapshots](../README.md#pipelines-tasks-and-snapshots).

A GitHub Actions job:

```yaml
- uses: actions/setup-node@v4
  with: { node-version: 22 }
- run: npm ci --omit=dev            # in your copy of API Workbench; Electron isn't needed
  working-directory: .api-workbench
- run: node .api-workbench/bin/api-workbench.js run --config api-client.json --env staging --junit api-results.xml
  env:
    AW_VAR_clientSecret: ${{ secrets.STAGING_CLIENT_SECRET }}
```

All options, the output, and a complete workflow: [README → Running in CI](../README.md#running-in-ci).
