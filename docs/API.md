# Olympus API v1

Base URL: `https://app.tryolympus.ai/api/v1`. JSON in, JSON out.

Do not follow redirects while sending an `Authorization` header. `https://tryolympus.ai` redirects
to `app.`; treat any 3xx from the API as a configuration error.

## Authentication

```
Authorization: Bearer oly_…
```

A token acts as the person who created it, with their role in each organization. It can be
limited to one organization when it is created. Get one with `olympus login` (device flow below)
or in the app under **Settings → API tokens**; the value is shown once. Revoke it on the same page.

## Responses

Success bodies are `{"data": …}`. Ids are strings: organization slug, agent `profile_name`,
webhook id `wh_…`, task id `t` + 7 base36 characters, subtask id `s` + 7. The organization is part of the path.

Errors are `{"error": {"code": "…", "message": "…", "details": {…}}}` (`details` only when there is something in it).

| HTTP | code | meaning |
|---|---|---|
| 400 | `bad_request` | malformed JSON body |
| 401 | `unauthorized` | missing, malformed or unknown token |
| 403 | `forbidden` | your role cannot do this |
| 404 | `not_found` | not found, or an organization you cannot see (also: a token limited to another organization) |
| 409 | `conflict` | the record changed since you read it; `details.current` may carry the current record |
| 409 | `crm_not_set_up` | this organization's CRM is not set up yet |
| 409 | `busy` | the agent is still answering the last message; see `Retry-After` (seconds), then send the same message again (see [Sessions](#sessions-ask-an-agent)) |
| 409 | `session_closed` | the session is closed; open a new one |
| 409 | `no_agent` | this organization has no agent to ask |
| 409 | `briefing_not_set_up` | you have not set up your briefing yet (see [Briefings](#briefings)) |
| 409 | `machine_needs_update` / `route_missing` | the organization's agent machine needs an update, or no longer has this webhook |
| 409 | `already_running` | that cron is already running; nothing new was queued (see [Crons](#crons) and [CRM](#crm)) |
| 409 | `not_queued` | the cron run could not be queued; `details.run` is the error receipt (see [Crons](#crons) and [CRM](#crm)) |
| 409 | `automation_required` | the deal has several automations; send `automation` or `all: true` (see [CRM](#crm)) |
| 409 | `invalid_transition` | the automation is not in a state this action can change (see [CRM](#crm)) |
| 422 | `invalid` | `details.fields` is `{field: ["message", …]}` |
| 429 | `rate_limited` | see `Retry-After` (seconds) |
| 502 | `agent_failed` | an agent could not do the job (breakdown only): `message` says why; nothing was saved |
| 503 | `crm_unavailable` | the CRM cannot be reached right now; see `Retry-After` (seconds) |
| 503 | `machine_not_ready` | the agent machine is unreachable or not connected (a session read never returns an empty list instead); nothing was saved, except a CRM write with `details.saved: true`, which may already be saved (see [CRM](#crm)); with an `Idempotency-Key` follow the message: it says whether a retry with the same key is safe or to read the record and not repeat the request (see [Idempotent creates](#idempotent-creates)) |
| 503 | `machine_uncertain` | an update may have been half-applied on the machine; read the webhook again |

Limit: 60 requests per minute per token.

## Endpoints

```
GET    /me                          → {data:{user:{email}, memberships:[{org:{slug,name}, role}], token:{name, last4, organization}}}
GET    /orgs/:org/agents            → {data:[{profile_name, name, paused, primary?, role_line?, created_at?}]}

GET    /orgs/:org/webhooks          → {data:[{id, name, agent, full_tools, url, last_delivery_at, last_delivery_status, created_at, approval, approved_at, created_via}]}
GET    /orgs/:org/webhooks/:id      → {data:{…, instructions, mode, signature, secret_set}}
POST   /orgs/:org/webhooks          {name, agent, instructions, full_tools?, mode?, signature?, provider_secret?}  → 201 {data:{…}, secret}
PATCH  /orgs/:org/webhooks/:id      {name?, agent?, instructions?, full_tools?, mode?, signature?, provider_secret?} → {data:{…}}
DELETE /orgs/:org/webhooks/:id      → 204

GET    /orgs/:org/crons                 → {data:[cron]}
GET    /orgs/:org/crons/:id             → {data:cron, runs:[run], page, per, more}
POST   /orgs/:org/crons                 {name, schedule, prompt, profile?} → 201 {data:cron}
PATCH  /orgs/:org/crons/:id             {name?, schedule?, prompt?, script?} → {data:cron}
DELETE /orgs/:org/crons/:id             → 204
POST   /orgs/:org/crons/:id/pause       {note?} → {data:cron}
POST   /orgs/:org/crons/:id/resume      {} → {data:cron}
POST   /orgs/:org/crons/:id/run         {} → 202 {data:{run}}
GET    /orgs/:org/crons/:id/runs[?page] → {data:[run], page, per, more}

GET    /orgs/:org/people            → {data:[{id, name, kind:"user"|"agent", email?, paused?, me}]}
GET    /orgs/:org/tags              → {data:["pricing","urgent",…]}

GET    /orgs/:org/tasks[?week]                           → {data:{week, current, version, me, tasks:[item…]}}
GET    /orgs/:org/tasks/:id[?week]                       → {data:item}
POST   /orgs/:org/tasks[?week]                           {text, description?, assignee?, section?, tags?, today?, one_thing?} → 201 {data:item}
PATCH  /orgs/:org/tasks/:id[?week]                       {text?, description?, assignee?, section?, tags?, add_tags?, remove_tags?, done?, today?, one_thing?} → {data:item}
DELETE /orgs/:org/tasks/:id[?week]                       → 204
POST   /orgs/:org/tasks/:id/subtasks[?week]              {text, assignee?} → 201 {data:item}
PATCH  /orgs/:org/tasks/:id/subtasks/:sid[?week]         {text?, done?, assignee?, today?} → {data:item}
DELETE /orgs/:org/tasks/:id/subtasks/:sid[?week]         → {data:item}
POST   /orgs/:org/tasks/:id/delegate[?week]              {agent?} → 201 {data:{task:item, session:{id, title, agent, url}}}
POST   /orgs/:org/tasks/:id/breakdown[?week]             {agent?} → {data:{task:item, agent, added:[subtask…]}}
POST   /orgs/:org/tasks/:id/breakdowns[?week]            {agent?} → 202 {data:{id:"bd_…", status:"queued", task_id, week, agent, created_at, finished_at, expires_at, status_url}}
GET    /orgs/:org/breakdowns/:id                         → {data:breakdown}

GET    /orgs/:org/days[?week]                            → {data:{week, days:[{day, closed, closed_at, score, entry}]}}
GET    /orgs/:org/days/:day                              → {data:{day, closed, closed_at, score, entry|null}}
PUT    /orgs/:org/days/:day                              {shipped?, blockers?, learnings?, reflection?, close?} → {data:{…as GET…}}

GET    /orgs/:org/sessions[/:id]                         → ask an agent: also POST, POST …/messages, DELETE (see Sessions)
GET    /orgs/:org/briefings/today | /:day                → {data:briefing}; POST /briefings/today asks for one (see Briefings)

GET    /orgs/:org/crm/…                                  → CRM: pipelines, tags, search, deals, people, companies (see CRM)
GET    /orgs/:org/subscriptions[/:id]                    → {data:[sub…]} | {data:sub}; also POST, PATCH, DELETE, rotate_secret, ping (see Subscriptions)
GET    /orgs/:org/event_types                            → {data:["task.created", …]}
```

- `token.organization` is `{slug, name}` for a token limited to one organization, otherwise `null`.
  Such a token only sees that organization's membership.
- Roles are `operator` and `teammate`. Reading agents and listing webhooks is open to members;
  reading one webhook (its instructions) and every write need `operator`.
- `agent` is an agent's `profile_name`. `full_tools` defaults to `false`.
- `primary`, `role_line` and `created_at` on agents are newer servers only; an absent field means unknown.
- `mode` is `run` or `inbox`. Omit it and the server chooses: `inbox` for an agent-turn token, `run` for a person.
- `signature` is a preset name or a custom scheme object (see [Delivering to a webhook](#delivering-to-a-webhook)). `provider_secret` is write-only: it is never returned, and it is not a field you put on the command line of the CLI.
- `approval` is `pending`, `approved` or `rejected`. `approved_at` is when an owner last approved it, or null. `created_via` is `console`, `api_person` or `agent_turn`, or null on a webhook created before this existed.
- List items carry `approval`, `approved_at` and `created_via`. Reading one webhook also returns `mode`, `signature`, `secret_set` and `instructions`.
- Create returns `secret` once. It is the generated signing secret for the `olympus` preset, and `null` for every other signature (you set `provider_secret` instead). It cannot be read again.

## Device login

How `olympus login` gets a token without a password ([RFC 8628](https://www.rfc-editor.org/rfc/rfc8628) shape). Neither call needs a token.

```
POST /device/code   {client_name?}  → {device_code, user_code:"ABCD-EFGH", verification_uri, verification_uri_complete, expires_in, interval}
POST /device/token  {device_code}   → 400 {"error":{"code":"authorization_pending" | "slow_down" | "expired_token" | "access_denied"}}
                                    → 200 {data:{token:"oly_…"}}
```

`/device/code` answers at the top level, not under `data`. Show `user_code`, send the person to
`verification_uri_complete`, and poll `/device/token` every `interval` seconds (add 5 on
`slow_down`) until it returns the token, which happens once. Stop at `expires_in`.

## Browser attach

How `olympus browser attach` lends a member's own browser to the organization's agent. Neither call takes an
`oly_` token: pair is unauthenticated like the device flow, and the relay accepts only the `obm_` machine token
pair mints. Both answer 404 for an organization that does not have browser attach enabled.

```
POST /browser/pair   {code, name?}  → 201 {data:{token:"obm_…", machine_id:"bm_…", relay_url:"wss://…/api/v1/browser/relay"}}
GET  /browser/relay  Authorization: Bearer obm_…  → 101, then a byte pipe to the organization's machine
```

- `code` is the 8-letter code shown as `XXXX-XXXX` in the app under **Settings → Rafita**, valid 10 minutes and
  good for one claim. Send it as shown: the server upcases it and drops non-letters. `name` labels the computer
  (at most 80 characters; blank becomes "Unnamed computer"). 10 pair attempts per 5 minutes per IP.
- One 404 covers every refusal — unknown, expired or already-claimed code, the feature off for the organization,
  an owner who is no longer a member — so a client cannot tell them apart. A missing or non-string `code`, or a
  malformed body, is 400.
- `token` is returned once, stored server-side as a digest, and is the only credential the relay reads.
  `relay_url` is on the same host. The CLI keeps it at `~/.config/olympus/browser.json`, mode 0600, and refuses a
  `relay_url` that is not `wss:` on the host it paired with (`ws:` only for loopback).

**The relay is a pipe, not an API.** The handshake must be HTTP/1.1 with the bearer in the `Authorization`
header; a session cookie and a `?token=` are never read. After the 101 the server forwards bytes and parses
nothing: binary frames only (a text frame closes the connection with 1003), each at most 1 MiB. What travels
inside them — stream multiplexing, CDP and the tunnelled TCP connections — is agreed between the CLI and the
organization's workbench bridge and is not part of this API. That bridge does not exist yet, so an attached
browser receives nothing today.

| Answer | Meaning |
|---|---|
| 400 | not a valid WebSocket handshake |
| 401 | missing, malformed, unknown or revoked token, or an owner who is no longer a member |
| 404 | browser attach is not enabled for this organization |
| 501 / 502 / 503 | the server cannot hijack the socket / the organization's machine did not answer or is on an older image / it is unavailable or at its connection cap |
| close 4401 | this computer was revoked |
| close 4409 | another connection attached as the same machine. One connection per machine, so two clients reconnecting for one machine evict each other indefinitely |
| close 1003 | the client sent a text frame |
| close 1006 / 1009 | the pipe dropped (a revoke mid-connection, a heartbeat failure or a deploy, none of which sends a close frame), or a frame or receive queue went over the limit |

A refused upgrade is not reliably distinguishable by status: Bun's WebSocket client, which the CLI uses, reports
no HTTP status for a non-101, so the CLI treats every refusal as transient — 1 s doubling to 60 s with jitter,
ten attempts, then it gives up. Back off like that whatever client you write: the relay has no throttle of its
own and every attempt counts against the member's own 300-requests-per-5-minutes IP budget, shared with their
browsing, so a tight retry loop can lock them out of the app.

## Delivering to a webhook

`POST` the raw body to the webhook's `url`. How you sign it is the webhook's `signature`: a preset name, or a custom scheme object. Header names below are matched case-insensitively; when you send a custom scheme, write them in lowercase.

A delivery to a webhook whose `approval` is `pending` or `rejected` is refused with HTTP 423 and does not run. A webhook a person creates or edits is `approved` immediately. One an agent creates, and an agent's later edit of the instructions, agent, tools, mode, signature or provider secret, stays `pending` until an owner approves it under **Olympus → Webhooks**. Rejecting a webhook that has never been approved deletes it; rejecting one that was approved stops it and keeps the URL. Fix the webhook and update it to submit it again. While ten webhooks are already pending, another agent create is refused.

### Presets

| Preset | Header | Format | What is signed |
|---|---|---|---|
| `olympus` | `X-Webhook-Signature-V2`, timestamp in `X-Webhook-Timestamp` | hex HMAC-SHA256 | `<unix seconds>.<raw body>` |
| `svix` | `svix-signature`, id `svix-id`, timestamp `svix-timestamp` | one or more `v1,<base64>`, separated by spaces | `<id>.<timestamp>.<raw body>` |
| `standard-webhooks` | `webhook-signature`, id `webhook-id`, timestamp `webhook-timestamp` | same as `svix` | same as `svix` |
| `github` | `X-Hub-Signature-256` | `sha256=` + hex HMAC-SHA256 | raw body |
| `stripe` | `Stripe-Signature` | `t=<unix seconds>,v1=<hex>` (further `v1` values may follow) | `<unix seconds>.<raw body>` |
| `linear` | `Linear-Signature` | hex HMAC-SHA256 | raw body |
| `calcom` | `X-Cal-Signature-256` | hex HMAC-SHA256, no prefix | raw body |
| `circleback` | `X-Signature` | hex HMAC-SHA256, with or without a `sha256=` prefix | raw body |
| `gitlab-token` | `X-Gitlab-Token` | the header value equals the secret | nothing; the token is compared, not an HMAC |

The `olympus` secret is generated for you and returned once on create (`X-Request-ID` is the event id; to retry, sign again with a fresh timestamp and resend the same id). Every other preset returns `secret: null`. You set the provider's secret as `provider_secret`. `svix` and `standard-webhooks` take a `whsec_` secret (the key is the base64 after that prefix, or the raw string when it does not start with `whsec_`). Every other non-olympus preset uses the raw secret string, including Stripe's `whsec_…`. A timestamp more than 300 seconds off is rejected. A non-olympus webhook with no secret set rejects the delivery.

```sh
TS=$(date +%s)
BODY='{"event":"example"}'
SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" -hex | sed 's/^.* //')
curl -X POST "$WEBHOOK_URL" \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Timestamp: $TS" \
  -H "X-Webhook-Signature-V2: $SIG" \
  -H "X-Request-ID: $(uuidgen)" \
  --data "$BODY"
```

That example is the `olympus` preset. For any other preset, sign the way the table says and send the provider's headers.

### Custom schemes

`signature` may be an object instead of a preset name. `kind` is `hmac` or `token`. Header names are lowercase. These names are rejected: `cookie`, `proxy-authorization`, `host`, `connection`, `keep-alive`, `content-length`, `transfer-encoding`, `te`, `trailer`, `upgrade`, `expect`, `via`, `forwarded`, `x-real-ip`, `version`, and any name starting with `x-forwarded-`, `fly-` or `x-olympus-`.

HMAC. `encoding` is `hex` or `base64`. `signed` is `body` (the raw body), `ts.body` (`<timestamp>.<raw body>`, and `timestamp_header` is required) or `id.ts.body` (`<id>.<timestamp>.<raw body>`, and both `id_header` and `timestamp_header` are required). `prefix` is optional text removed from the front of the header value before comparing. `tolerance_s` defaults to 300.

```json
{"kind":"hmac","header":"x-signature","encoding":"hex","prefix":"sha256=","signed":"body"}
```

```json
{"kind":"hmac","header":"x-signature","encoding":"base64","signed":"ts.body","timestamp_header":"x-timestamp","tolerance_s":300}
```

```json
{"kind":"hmac","header":"x-signature","encoding":"hex","signed":"id.ts.body","timestamp_header":"x-timestamp","id_header":"x-request-id"}
```

Token. The header value is compared to `provider_secret`. Nothing is hashed. `prefix` is optional: a string of at most 32 printable ASCII characters, and it may end in a space. When it is set, the header value must start with that prefix and the remainder is compared to `provider_secret`.

```json
{"kind":"token","header":"x-webhook-token"}
```

```json
{"kind":"token","header":"authorization","prefix":"Bearer "}
```

`authorization` is allowed as that header. The platform reads the inbound `Authorization` value (for example `Bearer …`) for a token or custom scheme that names it.

### Approval

`approval` on each webhook is `pending`, `approved` or `rejected`.

- `pending` — an owner must approve it in **Olympus → Webhooks** before a delivery is accepted. The CLI prints `an owner must approve this in Olympus → Webhooks` on stdout at a terminal, and on stderr when stdout is piped or `--json` is set (`--json` also returns it as `hint`).
- `approved` — deliveries are checked against the signature and then run or stored, following `mode`.
- `rejected` — an owner rejected it. The CLI prints `an owner rejected this; fix it and update to resubmit` on stdout at a terminal, and on stderr when stdout is piped or `--json` is set. A later update submits it for approval again.

## Tasks

Any member of the organization, `teammate` included, can read and write tasks; there is no role gate.
Every `people` and tasks response carries `Cache-Control: no-store`. An unknown task or subtask id (in
that week) is a 404 `not_found`.

**People.** Members first (by name; `kind:"user"`, `id:"u_<n>"`, `email`), then every agent, the primary
first (`kind:"agent"`, `id` is the `profile_name`, `paused`). `me:true` is on your own row only.
**Tags.** `GET /tags` returns the organization's tags across all weeks, most used first, at most 50.

**Week.** Tasks live in weeks. `?week=YYYY-MM-DD` works on every tasks route; any date is accepted and
normalised to that week's Monday (the response's `week`). Without it you get the current week. A
malformed value is 422 with `fields.week`. Reading a week that has no tasks returns `version:0,
tasks:[]` and stores nothing; writing to it creates it. `current` says whether `week` is the current
week; `me` is your person id. `tasks` is in board order: the starred (`one_thing`) task first, then
`the_rest`, then `backlog`, each by `order` then id.

**Item.**

```jsonc
{
  "id": "t8f3k2a", "text": "Ship the pricing page", "description": "",
  "section": "the_rest",          // "the_rest" | "backlog"; older tasks may read "one_thing"
  "order": 0, "done": false, "done_at": null,       // done_at: ISO 8601 or null
  "assignee": {"id": "u_12", "name": "Ada Lovelace", "kind": "user"} | null,
                                  // an id that no longer exists reads {"id":"u_9","name":null,"kind":null}
  "tags": ["pricing"],
  "today": false,                 // flagged for today
  "one_thing": false,             // starred: the person's one thing for the day
  "added_on": "2026-10-05" | null,
  "delegated_to": null, "delegated_at": null,       // read-only
  "subtasks": [{"id": "s1x2y3z", "text": "…", "done": false, "done_at": null,
                "assignee": {…} | null, "today": false, "order": 0}]
}
```

A new task is `done:false`, with no tags or subtasks unless given, at the end of its section; a new
subtask goes at the end of its parent's list. Subtask routes (POST answers 201) return the **parent**
item, including after a subtask is deleted. Task `DELETE` answers 204 with no body.

**Input rules.** Types are strict, and every failure is 422 `invalid` with `details.fields`. Unknown body
keys are ignored.

- `text`, `description`, `section` are strings. `text` is required and non-blank on create, and
  non-blank when present on update.
- `section` accepts `the_rest` or `backlog`; moving a task puts it at the end of the new section.
- `tags` is an array of strings (trimmed, blanks dropped, duplicates removed, order kept) and replaces
  the list. `add_tags` / `remove_tags` (same shape) edit it instead, so concurrent edits never drop each
  other's tags. Sending `tags` together with either is 422 `fields.tags`. Tags are exact strings
  (`Urgent` is not `urgent`).
- `done`, `today`, `one_thing` are JSON booleans. `done:true` sets `done_at` to now; `false` clears it.
  Repeating either is fine.
- `assignee` is a string, or `null` to unassign: `"me"`, a person id (`"u_12"`, `"zeus"`) or a member's
  email (case-insensitive). Anything that matches nobody in the organization is 422 `fields.assignee`
  (`must be a member or agent of this organization`); a paused agent is `is paused`.
- `today:true` flags the item for today. Refused with 422 `fields.today` when the week is not the
  current week, or when the owner is a person (or unassigned) who already has 3 items flagged today,
  counting tasks and subtasks. Agents have no cap. `today:false` removes the flag.
- `one_thing:true` stars the task as its assignee's one thing for the day. Refused with 422
  `fields.one_thing` when the week is not the current week, the task has no assignee, or that person
  already has a one thing that day (the message names the other task). `one_thing:false` removes it; a
  task with the older `one_thing` section moves to the end of `the_rest`.
- Every write bumps the week's `version`.
- Subtasks take `text`, `done`, `assignee` and `today` with the same rules.

## Agents on tasks

`POST /tasks/:id/delegate` and `POST /tasks/:id/breakdown` start an agent session, so they need a role
that may start one (members who can do so from the app); anyone else gets 403. Reading the task is
also required, and an unknown task id (in that week) is 404. `?week` selects the week the task id
belongs to.

`agent` (optional) is an agent's `profile_name`. Without it the task's assignee is used if it is an
active agent, otherwise the organization's primary agent. An unknown or paused agent, or an
organization with no agent at all, is 422 `fields.agent`.

**Delegate.** Opens a new session for the agent, seeded with the stored task's text and description
(the body cannot supply them), then records on the task `delegated_to` and `delegated_at`. The answer is
201 with the updated `task` and the `session`: `id`, `title` (a string or `null` while it is untitled),
`agent` (a display string; do not parse it) and `url` (an absolute link to the session). Calling it again
opens another session. The session is opened before it is recorded on the task: if the task is deleted
in between you get 404 and the session still exists.

**Breakdown.** Asks the agent for subtasks and appends them, up to 5 per task, then returns the updated
`task`, the agent's display name in `agent`, and `added`, the new subtask items in order. The request is
synchronous and can take up to about 90 seconds, so clients should allow at least 90 s (the CLI waits
100 s). Errors, none of which saves anything: 422 `fields.subtasks` when the task already has 5; 422
`fields.agent`; 503 `machine_not_ready` when the agent machine is not connected or unreachable; and
502 `agent_failed` when the agent's reply was unusable, too slow or refused, with a human-readable
`message`. If a client gives up waiting, the subtasks may still land; read the task to find out.

**Asynchronous breakdown.** `POST /tasks/:id/breakdowns` takes the same body, `?week` and checks as
`POST /tasks/:id/breakdown`, and answers at once: 202 with the breakdown's handle in `data.id` (`bd_…`,
scoped to the organization), `status:"queued"`, `Location` equal to `data.status_url`, and
`Retry-After: 3`, the poll interval. Starting again for the same task while it is still active answers
202 with the same handle and starts nothing new. Poll `GET /breakdowns/:id`; `status` is `queued`,
`running`, `succeeded`, `failed` or `expired`:

- `succeeded` adds `task_version`, `added_ids`, `task` (the task as stored now, `null` if it has since
  been deleted) and `added` (those subtasks).
- `failed` adds `error:{code, message}`; the message is a fixed sentence. Codes include `full`,
  `no_agent`, `task_gone`, `machine_not_ready`, `agent_failed`, `unreadable` and `timed_out`.
- A handle is kept 24 hours. After that it reads `{id, status:"expired", expires_at}` only, and later
  404.

An unknown handle, another organization's and a non-member's all get the same 404. One breakdown runs
per organization at a time, synchronous or not: starting one for another task meanwhile is 429
`rate_limited` with `Retry-After: 15`. Both start routes share a limit of 2 per minute per token; status
reads count only against the general limit. 503 `not_queued` means it could not be queued: nothing will
run, and `details.breakdown` is the closed receipt. Other refusals are as for the synchronous route.
Build the status path from the organization and the handle you were given; the CLI does not follow
`status_url` or `Location`. The synchronous route above is unchanged; the CLI uses only this one.

## Days (close of day)

A day is a weekday, `YYYY-MM-DD`, Monday to Friday; anything malformed or on a weekend is 422
`fields.day`. These routes only ever show and change **your own** entries, never a teammate's.
`?week` on `GET /days` works as for tasks (any date, normalised to Monday; malformed is 422
`fields.week`). Responses carry `Cache-Control: no-store`.

`GET /days` returns the week's five weekdays in order. `closed` is true once the entry has been closed
(`closed_at` is then an ISO 8601 time); `score` is the stored score or `null`. A day with nothing saved
has `entry:null`, `closed:false`, `closed_at:null`, `score:null`.

```jsonc
"entry": {
  "shipped": "…", "reflection": "…",
  "blockers":  [{"id": "b1", "text": "…"}],
  "learnings": [{"id": "l1", "text": "…"}],
  "summary": {"tasks_created": 0, "tasks_done": 0, "one_thing_progress": …, "learnings": 0,
              "allocation": [{"tag": "pricing", "count": 2}]},
  "agent_note": null,             // string once the agent has written one
  "week_close": false
}
```

`PUT /days/:day` saves the entry and answers with the same shape as `GET /days/:day`.

- **Merge.** Keys you do not send keep their stored value. `blockers` and `learnings` are arrays of
  strings that **replace** the stored list (ids are assigned `b1…` / `l1…` in order). `shipped` and
  `reflection` are strings.
- **`close`** is a boolean, default `true`: the entry is marked closed and `closed_at` is set.
  `close:false` saves a draft and leaves `closed_at` as it was; the response's `closed` says whether the day is closed.
- **Read-only.** `summary`, `score` and `agent_note` are computed by the server; they cannot be set
  through this endpoint. Closing a week is not available through the API.
- Types are strict; a wrong type is 422 on that field.

## Sessions (ask an agent)

A session is a conversation with one agent. Any member can open one and talk to any active agent in
the organization. A session is private to the person who opened it and its participants; to anyone
else it is a plain 404 `not_found`. Responses carry `Cache-Control: no-store`.

```
GET    /orgs/:org/sessions[?state=open|closed|all&agent=<slug>&page=N]  → {data:{sessions:[session…], total, page, per}}
POST   /orgs/:org/sessions                {agent, title?}               → 201 {data:session}
GET    /orgs/:org/sessions/:id[?after=<message id>]                     → {data:{session, messages:[message…], turn}}
POST   /orgs/:org/sessions/:id/messages   {text}                        → 202 {data:{turn}}
DELETE /orgs/:org/sessions/:id                                          → {data:session}
```

```jsonc
// session
{ "id": "123", "agent": {"slug": "hermes", "name": "Hermes"}, "title": null,   // string or null
  "state": "open",                                  // "open" | "closed"
  "opened_by": {"id": "u_12", "name": "Ada"},       // or null
  "created_at": "…", "last_activity_at": null,      // ISO 8601; last_activity_at may be null
  "turn": turn }
// turn
{ "state": "idle", "started_at": null, "error": null }
//   state: "idle" | "queued" | "running" | "failed"
//   started_at: ISO 8601 or null. It names the turn: it is set when a turn is accepted, stays the same
//   until that turn ends, and is null when idle. error: a short reason when state is "failed", otherwise null
// message
{ "id": "1001", "role": "user", "text": "…", "created_at": "…", "sender": {"id": "u_12", "name": "Ada"} }
//   role: "user" | "assistant"; sender is who typed a user message. It is null on assistant messages,
//   and on a user message whose author is unknown or no longer in the organization
```

Only the text of user and assistant messages is exposed: no tool calls, tool output or file paths.

- **List.** `state` defaults to `open`; newest activity first. A bad `state` or `page` is 422 on that field.
- **Open.** `agent` is the agent's `profile_name`; an unknown or paused agent is 422 `fields.agent`.
  `title` is optional, at most 100 characters (422 `fields.title`). Any other key is 422 on that key.
  Opening a session does not start a turn; send a message next. 409 `no_agent` when the organization has no agent.
- **Read.** Without `after` you get the whole thread, capped at the **last 200 messages**. With
  `?after=<message id>` you get only the messages after that id, in order; an id that is not in this
  session is 422 `fields.after`, except an id the session used to have: after the agent compacts a long
  conversation, an older id answers 200 with the messages after its position, which can include ones you
  have already seen. De-duplicate by `id`. `turn` is the same object as `session.turn`. Message text is read
  live from the agent's machine and is not stored by the API; if the machine cannot be reached the
  answer is 503 `machine_not_ready`, never an empty `messages` list that looks like an empty conversation.
- **Send.** `text` is a non-blank string up to a server-defined maximum (422 `fields.text` otherwise).
  The reply is 202 with the turn, which starts `queued`. The agent answers asynchronously.
- **Close.** `DELETE` closes the session and returns it with `state: "closed"`. The transcript is kept.
  Sending to a closed session is 409 `session_closed`.

**One turn at a time.** While the agent is still answering, another message is 409 `busy` with
`Retry-After` (seconds). The API does not queue the message and does not steer the running turn: wait
that long and send the same message again, so every message gets exactly one reply.

**Waiting for a reply.** After the 202, poll `GET /sessions/:id?after=<id of the last message you have>`
about every 2 seconds, and honour `Retry-After` on any 429 or 503. The turn is over when `turn.state`
is `idle` (the reply is normally in `messages`; if it is not there yet, read again shortly) or `failed` (`turn.error` says why). Replies can take minutes. The 202 does not identify the accepted message, so a client recognises its own message in `messages` by `sender.id` (its own user id) and the text it sent; if someone else sends a message in the same session at the same moment, the replies cannot be told apart exactly.

## Briefings

A briefing is the morning summary your own agent writes for you. These routes only ever show **your
own** briefing, never a teammate's. Responses carry `Cache-Control: no-store`.

```
GET  /orgs/:org/briefings/today          → {data:briefing}
GET  /orgs/:org/briefings/:day           → {data:briefing}    # YYYY-MM-DD
POST /orgs/:org/briefings/today          → 202 {data:briefing}
```

```jsonc
{ "day": "2026-10-12", "state": "ready",     // "none" | "pending" | "ready" | "failed"
  "document": {…},                           // an object when ready, otherwise null
  "session_id": "123", "requested_at": "…" } // both null while state is "none"
```

- A day with no briefing is `state: "none"` with 200, not a 404. A `:day` that is not a valid date is
  422 `fields.day`.
- `pending` means the agent is writing it; `failed` means it could not. Poll `GET /briefings/today`
  until it is `ready` or `failed`. `session_id` is the session in which the agent wrote it.
- `document` is present only when the state is `ready`. Its fields are set by the server and can
  grow over time: read the ones you know and ignore the rest.
- `POST /briefings/today` asks your agent to write today's briefing and answers 202 with the briefing
  (normally `pending`). Repeating it is safe: it does not start a second one.
- Errors: 409 `briefing_not_set_up` when you have not set up your briefing yet; 409 `no_agent` when the
  organization has no agent; 503 `machine_not_ready` when the agent machine cannot be reached.

## Crons

A cron is a scheduled job on the organization's agent machine. Responses carry `Cache-Control: no-store`.
Any member can list, read one cron and read its runs. Creating, updating, pausing, resuming and deleting
need `operator`. Running one needs `operator` or that cron's owner. An agent-turn token has the typist's
rights. A non-member is 404 `not_found`.

```
GET    /orgs/:org/crons                 → {data:[cron]}
GET    /orgs/:org/crons/:id[?page]      → {data:cron, runs:[run], page, per, more}
POST   /orgs/:org/crons                 {name, schedule, prompt, profile?} → 201 {data:cron}
PATCH  /orgs/:org/crons/:id             {name?, schedule?, prompt?, script?} → {data:cron}
DELETE /orgs/:org/crons/:id             → 204
POST   /orgs/:org/crons/:id/pause       {note?} → {data:cron}
POST   /orgs/:org/crons/:id/resume      {} → {data:cron}
POST   /orgs/:org/crons/:id/run         {} → 202 {data:{run}}
GET    /orgs/:org/crons/:id/runs[?page] → {data:[run], page, per, more}
```

```jsonc
{ "id": "c1", "name": "Morning", "profile_name": "zeus",     // "*" is org-wide, not tied to one agent
  "schedule": "weekdays at 7:00",                            // a readable description, or the expression unchanged
  "state": "live",                                           // "live" | "paused"
  "paused": false, "paused_note": null,
  "owner": { "id": 12, "name": "Ada" },                      // null when no owner is recorded
  "prompt": "Read the board", "script": null,
  "last_run_at": "2026-11-07T12:00:00Z", "last_status": "ok",
  "last_error": null, "last_delivery_error": null,
  "latest_receipt": { /* run, or null */ },
  "recent_failures": [ /* up to 10 error runs, newest first */ ] }
```

```jsonc
{ "id": 7, "cron_id": "c1", "profile_name": "zeus",
  "state": "ok",                                             // "running" | "ok" | "error" | "unknown"
  "trigger": "manual", "actor": "Ada",
  "started_at": "…", "finished_at": "…",                     // finished_at is null while running
  "receipt": { }, "error": null }
```

- `schedule` on create and update is the expression or the words you send. In a response it is a readable
  description of the stored expression, or that expression unchanged when the server will not phrase it.
  Print it as sent.
- `profile` on create is an agent's `profile_name`. Omit it for an org-wide cron; the response then has
  `profile_name` `"*"`. Create does not accept `script` (it is dropped); set a script with `PATCH`.
- `pause` takes an optional `note` string. A blank note is stored as null. `resume` and `run` take `{}`.
- `last_status` is the machine's last status. A missing one is null.
- Runs are newest first, 10 per page. `page` defaults to 1 and must be a positive integer (422
  `fields.page` otherwise). `more` is true when another page exists. `GET /crons/:id` returns the cron
  plus that same page of runs.
- `POST …/run` answers 202 `{data:{run}}` when the run was queued. 409 `already_running` means one is
  already in progress and sends no run. 409 `not_queued` means it could not be queued; `details.run` is
  the error receipt. Poll `GET …/runs` from `page=1`, following `more`, until the opened run's
  `state` is `ok`, `error` or `unknown`. `running` is still open. On 503 `machine_not_ready` or 409
  `machine_needs_update`, stop:
  stored receipts are kept, and the machine was not reached. Other 5xx responses and 429 can be retried
  until your own deadline; honour `Retry-After`.
- 422 `invalid` is `details.fields`, as elsewhere. The prompt, the script and a pause note are data.

## External agent tools (MCP)

One endpoint gives a person the same tools an external coding agent gets: memory, session files, skills,
scripts, crons, CRM, Blueprint and more. The CLI calls it for you (commands below); any MCP client can too.

```
POST /orgs/:org/mcp        Authorization: Bearer oly_…        Content-Type: application/json
```

- The bearer is the token `olympus login` stores, or `OLYMPUS_API_KEY`. It acts as the person who made it:
  memory notes and script edits are recorded as that person, through an external agent.
- Owners and admins only. A non-member, or an unknown organization, is 404 `not_found`. A member without
  the role gets HTTP 403 with a JSON-RPC body whose `error.code` is `-32001`. An organization agent's own
  key is refused the same way.
- Do not send an `Origin` header; a foreign one is 403. The CLI sends none.
- JSON-RPC 2.0, stateless: one JSON object per POST (no batches), one JSON reply (no sessions, no SSE).
  A body without `jsonrpc` or `id` is HTTP 400 with `-32600`.

```
→ {"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}
← {"jsonrpc":"2.0","id":1,"result":{"instructions":"…", …}}

→ {"jsonrpc":"2.0","id":2,"method":"tools/list"}
← {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name","description","inputSchema","annotations?"}]}}

→ {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"brain_search","arguments":{"query":"pricing"}}}
← {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"…"}]}}
← {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"why"}],"isError":true}}
```

- `initialize` returns `instructions`: the rules for working with Olympus (who you act as, this
  organization's and your own rules, the tool list). It is capped; the full text is the `olympus_rules` tool.
  `olympus guide` prints it.
- `tools/list` is per organization: a tool switched off for the organization is not listed.
  `olympus tools` is the live list; the table below is a snapshot.
- `tools/call` returns `content` blocks, mostly one `text` block (often JSON, as a string). A tool that
  says no returns HTTP 200 with `isError: true` and the reason as text, including a missing required
  argument. A tool that is not listed for the organization answers like that too.
- Protocol errors are JSON-RPC `error`s: `-32602` with "Unknown tool." or "Arguments must be an object.".

### Tools

`*` is required. Reads are safe to repeat; the rest change something.

| tool | arguments | what it does | CLI |
|---|---|---|---|
| `olympus_rules` | | the full rules text | `olympus tool olympus_rules` |
| `brain_search` | `query*`, `scope` (`org`/`private`/`both`), `limit` (1-20) | search shared memory and your private notes | `olympus memory search "pricing" --scope org --limit 5` |
| `brain_read` | `slug*` | read one memory page | `olympus memory get clients/acme` |
| `brain_save` | `slug*`, `content*`, `private` | write a page (100 KB max) | `olympus memory save clients/acme "Renews in March" --private` |
| `artifacts_list` | `session_id` | files in your sessions, newest first | `olympus artifacts list --session s_1` |
| `artifact_read` | `session_id*`, `artifact_id*`, `offset`, `length` (1-61440) | read a file, a page at a time (an image comes back as an image) | `olympus artifacts get s_1 af_1 --offset 0 --length 20000` |
| `artifact_upload` | `session_id*`, `name*`, `text*` (256 KB max) | add a text file to a session | `olympus artifacts upload s_1 notes.md` |
| `artifact_upload_url` | `session_id*`, `name*` | one-time link to upload a big or binary file with curl | `olympus tool artifact_upload_url '{"session_id":"s_1","name":"logo.png"}'` |
| `artifact_download_url` | `session_id*`, `artifact_id*` | one-time link to download a file with curl | `olympus tool artifact_download_url '{"session_id":"s_1","artifact_id":"af_1"}'` |
| `skills_list` | `agent` | shared skills, or one agent's | `olympus skills list --agent zeus` |
| `skill_read` | `path*`, `agent` | read a skill file, or list a directory | `olympus skills read my-skill/SKILL.md` |
| `scripts_list` | | scripts, collectors and workflow files on the machine | `olympus scripts list` |
| `script_read` | `path*`, `offset` | read a script in 64 KB pages, with its `sha256` | `olympus scripts read collectors/daily.py` |
| `script_edit` | `path*`, `why*`, `expected_sha256*`, `content` or `old_text`+`new_text` | edit a script; the old file is backed up | `olympus scripts edit collectors/daily.py --sha256 <hex> --why "fix date" --old 2025 --new 2026` |
| `script_backups` | `path*` | a script's backups (30 days, newest 20) | `olympus tool script_backups '{"path":"collectors/daily.py"}'` |
| `script_undo` | `path*`, `expected_sha256*`, `backup_id`, `why` | put a script back as before an edit | `olympus scripts undo collectors/daily.py --sha256 <hex>` |
| `script_run` | `path*`, `args` (up to 10), `profile` | run a script now | `olympus scripts run collectors/daily.py --wait` |
| `script_run_status` | `run_id*`, `offset` | a run's state, exit code and output from `offset` | `olympus tool script_run_status '{"run_id":"r_1","offset":0}'` |
| `cron_logs` | `id*`, `profile`, `limit` (1-5) | newest outputs of a cron, by id or exact name | `olympus scripts logs morning --limit 3` |
| `factory_status` | `unit`, `period` | what the Factory screen shows for a unit | `olympus tool factory_status '{"unit":"main"}'` |
| `crons_list` | | the organization's crons | `olympus tool crons_list` |
| `cron_show` | `id*` | one cron and its recent runs | `olympus tool cron_show '{"id":"morning"}'` |
| `cron_create` | `name*`, `schedule*`, `prompt*`, `profile` | create a cron (live at once) | `olympus tool cron_create '{"name":"Morning","schedule":"weekdays at 7:00","prompt":"Read the board"}'` |
| `cron_update` | `id*`, `name`, `schedule`, `prompt`, `script` | change a cron | `olympus tool cron_update '{"id":"morning","schedule":"weekdays at 8:00"}'` |
| `cron_pause` | `id*` | pause a cron | `olympus tool cron_pause '{"id":"morning"}'` |
| `cron_resume` | `id*` | resume a paused cron | `olympus tool cron_resume '{"id":"morning"}'` |
| `cron_run` | `id*` | run a cron once, now | `olympus tool cron_run '{"id":"morning"}'` |
| `crm_search` | `q*`, `entity` (`deal`/`person`/`company`) | search by name | `olympus tool crm_search '{"q":"acme"}'` |
| `crm_pipelines` | `archived` | pipelines and their stages | `olympus tool crm_pipelines` |
| `crm_deals` | `status`, `pipeline`, `stage`, `owner`, `q`, `sort`, `archived`, `page` | list deals, 50 a page | `olympus tool crm_deals '{"status":"open"}'` |
| `crm_deal` | `id*` | one deal with notes and tasks | `olympus tool crm_deal '{"id":"d_1"}'` |
| `crm_deal_create` | `name`, `amount`, `currency`, `next_action`, `pipeline`, `stage`, `owner`, … | create a deal | `olympus tool crm_deal_create '{"name":"Acme renewal","pipeline":"sales"}'` |
| `crm_deal_update` | `id*`, deal fields, `tags`, `lost_reason`, `version` | change a deal | `olympus tool crm_deal_update '{"id":"d_1","next_action":"Call Ada"}'` |
| `crm_deal_move` | `id*`, `stage*`, `from_stage`, `pipeline` | move a deal to another stage | `olympus tool crm_deal_move '{"id":"d_1","stage":"won"}'` |
| `crm_deal_note` | `id*`, `body*` | add a note to a deal | `olympus tool crm_deal_note '{"id":"d_1","body":"Sent the quote"}'` |
| `crm_deal_task` | `id*`, `title*`, `due_at`, `assignee` | add a task to a deal | `olympus tool crm_deal_task '{"id":"d_1","title":"Follow up","due_at":"2026-12-20T09:00:00Z"}'` |
| `crm_records` | `entity*` (`person`/`company`), `q`, `sort`, `archived`, `page` | list people or companies | `olympus tool crm_records '{"entity":"company"}'` |
| `crm_record` | `entity*`, `id*` | one person or company | `olympus tool crm_record '{"entity":"person","id":"p_1"}'` |
| `crm_record_create` | `entity*`, then the person's or company's fields | create a person or company | `olympus tool crm_record_create '{"entity":"company","name":"Acme"}'` |
| `crm_record_update` | `entity*`, `id*`, fields, `tags`, `version` | change a person or company | `olympus tool crm_record_update '{"entity":"person","id":"p_1","tags":["vip"]}'` |
| `google_request` | `method*` (`GET`/`POST`/`PUT`), `url*`, `query`, `body` | call a Google API with your own Google connection | `olympus tool google_request '{"method":"GET","url":"https://gmail.googleapis.com/gmail/v1/users/me/labels"}'` |
| `notion_call` | `tool*`, `arguments` | read or search Notion with your own connection | `olympus tool notion_call '{"tool":"notion-search","arguments":{"query":"roadmap"}}'` |
| `org_agent_delegate` | `task*`, `title` | hand a job to the organization's default agent | `olympus tool org_agent_delegate '{"task":"Check the pricing page"}'` |
| `org_agent_session` | `session_id*`, `after` | read that session's messages | `olympus tool org_agent_session '{"session_id":"s_1"}'` |
| `org_agent_message` | `session_id*`, `text*` | send a follow-up in that session | `olympus tool org_agent_message '{"session_id":"s_1","text":"Go on"}'` |
| `whatsapp_draft` | `to*`, `text*` (4096 max) | queue a draft from your own WhatsApp for approval | `olympus tool whatsapp_draft '{"to":"+15550100","text":"Hi"}'` |
| `blueprint_read` | | the organization's Blueprint, with its `sha256` | `olympus blueprint show` |
| `blueprint_update` | `document*`, `base_sha256*`, `note`, `draft_sha256` | save the whole Blueprint | `olympus tool blueprint_update - < update.json` |
| `dashboard_read` | | the Dashboard, with its `sha256` | `olympus tool dashboard_read` |
| `dashboard_update` | `document*`, `base_sha256*` | save the whole Dashboard | `olympus tool dashboard_update - < dashboard.json` |
| (`initialize`) | | the rules text | `olympus guide` |
| (`tools/list`) | | the tools this organization has | `olympus tools` |

Org selection works as for every command (`--org acme` or the saved default). `olympus tool NAME [JSON|-]`
takes the arguments object as JSON, or `-` for stdin; it defaults to `{}`.

### CLI behaviour

Text is the default and may change. `--json` is the stable contract:

- Per-tool commands print `{"data":<payload>}` on one line: the tool's JSON, else its text, else its
  content blocks. `guide` prints `{"data":{"instructions":"…"}}` and `tools` prints `{"data":{"tools":[…]}}`.
- `olympus tool` prints the raw MCP `result` (`content`, and `isError` when set), not wrapped in `data`.
  A tool that said no is exit 6 with the error on stderr; there is no result on stdout.
- Errors go to stderr as `{"error":{"code","message"}}`.
- The text forms (piped or not) are for people and may change; do not parse them.

```sh
olympus memory search "pricing" --org acme --json
olympus tool crm_deals '{"status":"open"}' --org acme --json
olympus guide --org acme
```

| exit | meaning |
|---|---|
| 0 | ok |
| 1 | usage, including invalid JSON for `olympus tool`, and an upload that is not UTF-8 text or is over 256 KB |
| 2 | not signed in, or a bad token |
| 3 | not a member, or unknown organization; or `unknown_tool` |
| 4 | `forbidden`: not an owner or admin, or an organization agent's key |
| 5 | network, timeout, 429 or 5xx; `machine_unavailable` (the machine is unreachable or busy, or Olympus had an internal error: retry); `wait_limit` (`scripts run --wait` ended early: still running); `changed_while_reading` (a script changed between pages: read again); `invalid_request` (the CLI sent a bad envelope); `rpc_error` (another JSON-RPC error); `bad_response` (the reply was not what the CLI expects) |
| 6 | `tool_error`: the tool said no, and the message says why; also `invalid_params` |
| 130 | Ctrl-C, while waiting or while starting a run |

On exit 5 from a write (memory save, artifacts upload, scripts edit, undo or run) the message ends with
"(outcome unknown; check before retrying)": check before retrying. `olympus tool` does not add that sentence,
so after exit 5 from a writing tool called that way, check as well.

### Scripts

- `edit` and `undo` need the `sha256` that `scripts read` shows; the server refuses a stale write.
- `scripts read PATH` without `--offset` reads every page; `--offset N` reads one. Output is byte-exact when
  piped, so `scripts read` can feed `scripts edit --file -`. The text goes to stdout; stderr gets `sha256 <hex>`,
  then `redacted N` when N secrets are masked (`--json` keeps the server's count; 0 means none) and, for one page, `more: --offset N` when there is more.
  `--json` gives `{"data":{"path","content","sha256","bytes","redacted"}}` (one page: the page as the server
  sent it, with `next_offset`). If the file changes between pages the CLI stops with exit 5
  `changed_while_reading`.
- Where the read says `redacted`, secrets are masked in what you see: change it with `--old/--new`, not
  `--file`, or the masks would be written back. `scripts run` and `scripts logs` report the same `redacted N`
  on stderr.
- `scripts list` prints a table of the files (`--json` has the whole payload: `truncated`, `roots`, `files`); stderr
  says `truncated` when more files exist. `scripts logs CRON [--profile P] [--limit N]` prints, for each output,
  a `== <time> ==` line and the output text (byte-exact when piped); `--json` has `outputs` with `at`, `content`
  and `redacted`.
- `scripts run PATH [ARG…] [--profile P]` starts a run and waits briefly. With `--wait [--timeout S]`
  (default 330 seconds) the CLI polls `script_run_status` until the run finishes, printing output as it
  arrives, and reading on after the run finishes until its output is all there (the server returns it in 64 KB
  pages). A finished run exits 0 whatever the script's own exit code; that code is in the output
  (`exit_code` in `--json`, with the whole output in `output`). Without `--wait` it prints the output so far,
  and stderr gets `state …`, `exit_code …` (when known) and `run_id …`, then, while the run is still going,
  the line to continue with. If a `--wait` ends early (`--timeout`, or the server's own limit) it is exit 5
  `wait_limit`, and the message holds that line (`--timeout` only goes with `--wait`; with `--json` the error's
  `details` also hold `{run_id, output, next_offset}`: the output captured so far), such as
  `olympus tool script_run_status '{"run_id":"r_1","offset":4096}'`. At most 10 `ARG`s; put flags meant for the
  script after `--`.

```sh
olympus scripts read collectors/daily.py --org acme
olympus scripts edit collectors/daily.py --sha256 <hex> --why "fix date" --file fixed.py --org acme
olympus scripts run collectors/daily.py --wait --timeout 120 --org acme
olympus scripts undo collectors/daily.py --sha256 <hex> --org acme
```

### Artifacts and Blueprint

- `artifacts upload` is text only (UTF-8, 256 KB at most); the name defaults to the file's name and is
  required with `-`. For a binary or bigger file, ask for a link with `olympus tool artifact_upload_url`
  and `curl` to it.
- `artifacts list` prints one row per file (session_id, title, id, name, kind, size; a session with no files gets a
  row of dashes); `--json` has the sessions with their `artifacts`.
- `memory get` prints the page `content` as is when piped; `--json` has `{slug, content, author}`.
- `memory save --private` stores the page under your own private area (`private/u<id>/SLUG` on the server), so the
  slug a later `memory search` shows is that longer one, not the one you gave.
- `artifacts get` prints the file text; when more remains, stderr says `more: --offset N`. An image prints a
  one-line summary, on a terminal or not; `--json` has the data.
- `blueprint show` runs `blueprint_read`. Where Blueprint is off for the organization, `blueprint_*` and
  `dashboard_*` are hidden from `tools/list` and a call returns a tool error (exit 6).

## CRM

Everything is under `/orgs/:org/crm`. Reading is open to any member. Every write needs `operator`, except
`automation_pause`, `automation_resume` and `automation_run`, which any member can call.
Responses carry `Cache-Control: no-store`. An unknown record id, or an organization you cannot see,
is the usual 404 `not_found`.

**Shapes grow.** The server may add fields to any object below over time. Clients must ignore fields
they do not know. Ids are opaque strings: store and send them back unchanged. Amounts are
whole-number strings (`"1200"`); send a number or a decimal string. Times are ISO 8601.

```
GET    /orgs/:org/crm/pipelines[?archived=include]           → {data:[pipeline]}
GET    /orgs/:org/crm/pipelines/:id                          → {data:pipeline-detail}
POST   /orgs/:org/crm/pipelines            {name, stages:[{name, kind}], currencies?} → 201 {data:pipeline-detail}
PATCH  /orgs/:org/crm/pipelines/:id        {name?, stages?:[{id?, name, kind}], removals?:[{stage, move_to}], restores?:[id], currencies?, version?} → {data:pipeline-detail}
POST   /orgs/:org/crm/pipelines/:id/archive {archived}                → {data:pipeline-detail}
POST   /orgs/:org/crm/deals/:id/automation_pause   {automation?, all?} → {data:{state}}
POST   /orgs/:org/crm/deals/:id/automation_resume  {automation?, all?} → {data:{state}}
POST   /orgs/:org/crm/deals/:id/automation_run     {automation?}       → 202 {data:{state:"triggered", run}} | 200 {data:{state:"cron_paused"}}
GET    /orgs/:org/crm/tags[?entity=deal|person|company]      → {data:["…"]}
GET    /orgs/:org/crm/search?q=…[&entity=deal|person|company] → {data:[{entity, id, label, sub}]}

GET    /orgs/:org/crm/deals[?pipeline&stage&status&q&owner&archived&sort&page] → {data:{deals:[row], total, page, per}}
GET    /orgs/:org/crm/deals/:id                              → {data:deal}
POST   /orgs/:org/crm/deals                {name, pipeline?, stage?, amount?, currency?, next_action?, owner?, company?, person?} → 201 {data:deal}
PATCH  /orgs/:org/crm/deals/:id            {name?, amount?, currency?, next_action?, lost_reason?, tags?, version?} → {data:deal}
POST   /orgs/:org/crm/deals/:id/move       {stage, from_stage?}                → {data:deal}
PUT    /orgs/:org/crm/deals/:id/owner      {owner: email|"me"|null, expected?} → {data:deal}
PUT    /orgs/:org/crm/deals/:id/company    {id} | {name, …}, expected?        → {data:deal}
PUT    /orgs/:org/crm/deals/:id/person     {id} | {full_name, …}, expected?   → {data:deal}
POST   /orgs/:org/crm/deals/:id/notes      {body}                             → 201 {data:deal}
POST   /orgs/:org/crm/deals/:id/tasks      {title, due_at?, assignee?}        → 201 {data:deal}
PATCH  /orgs/:org/crm/deals/:id/tasks/:task_id {done}                         → {data:deal}
POST   /orgs/:org/crm/deals/:id/archive    {archived}                         → {data:deal}
DELETE /orgs/:org/crm/deals/:id/company[?expected=ID]                 → {data:deal}
DELETE /orgs/:org/crm/deals/:id/person[?expected=ID]                  → {data:deal}
GET    /orgs/:org/crm/deals/:id/deletion_preview             → {data:{entity, id, name, impact}}
DELETE /orgs/:org/crm/deals/:id                              → 204

GET    /orgs/:org/crm/people[?q&sort&page&archived]          → {data:{people:[row], total, page, per}}
GET    /orgs/:org/crm/people/:id                             → {data:person}
POST   /orgs/:org/crm/people               {full_name, email?, phone?, job_title?, linkedin_url?, company?} → 201 {data:person}
PATCH  /orgs/:org/crm/people/:id           {full_name?, email?, phone?, job_title?, linkedin_url?, notes?, tags?, version?} → {data:person}
POST   /orgs/:org/crm/people/:id/archive   {archived}                         → {data:person}
POST   /orgs/:org/crm/people/:id/tasks     {title, due_at?, assignee?}        → 201 {data:person}
GET    /orgs/:org/crm/people/:id/deletion_preview            → {data:{entity, id, name, impact}}
DELETE /orgs/:org/crm/people/:id                             → 204

GET    /orgs/:org/crm/companies[?q&sort&page&archived]       → {data:{companies:[row], total, page, per}}
GET    /orgs/:org/crm/companies/:id                          → {data:company}
POST   /orgs/:org/crm/companies            {name, domain?, website?, industry?, linkedin_url?, phone?, city?} → 201 {data:company}
PATCH  /orgs/:org/crm/companies/:id        {name?, domain?, website?, industry?, linkedin_url?, phone?, city?, notes?, tags?, version?} → {data:company}
POST   /orgs/:org/crm/companies/:id/archive {archived}                        → {data:company}
POST   /orgs/:org/crm/companies/:id/tasks  {title, due_at?, assignee?}        → 201 {data:company}
GET    /orgs/:org/crm/companies/:id/deletion_preview         → {data:{entity, id, name, impact}}
DELETE /orgs/:org/crm/companies/:id                          → 204

PATCH  /orgs/:org/crm/tasks/:task_id       {done}                             → {data:{id, title, status, due_at, assignee}}
```

**Lists.** `page` starts at 1; `total`, `page` and `per` describe the page you got. Filters are strict: an
unknown `status` or `sort` is 422 with `fields.<param>`, not ignored. Deals take `status`
(`open`, `won`, `lost`), `stage` (a stage id, or `none`), `owner` (a member email, `me` or `none`) and
`archived` (`only` or `include`; archived records are left out by default). `stage` without `pipeline` is 422 (also on create). People and companies take `q`, `sort`,
`page` and `archived`. `search` needs a non-empty `q` and returns at most 5 results per entity (15 in all).

**Shapes.** A deal in a list is a row; fetching one returns the full deal.

```jsonc
// deal row
{ "id": "…", "name": "Acme renewal", "amount": "1200" | null, "currency": "USD" | null,
  "status": "open" | "won" | "lost" | null,
  "pipeline": {"id": "…" | null, "name": "…"} | null,
  "stage": {"id": "…", "name": "…", "kind": "…"} | null, "in_stage_since": "…" | null,
  "company_name": "…" | null, "person_name": "…" | null, "person_email": "…" | null,
  "owner_email": "…" | null, "next_action": "…" | null,
  "tags": ["…"], "archived": false, "updated_at": "…" }

// deal (GET/POST/PATCH and every deal action): the row's fields, except company_name,
// person_name and person_email, plus
{ "lost_reason": "…" | null, "created_at": "…", "version": "<opaque>", "pipeline_currencies": ["USD"],
  "company": {…company} | null, "person": {…person} | null,
  "stages": [{"id": "…", "name": "…", "kind": "…", "position": 0}],      // the deal's pipeline
  "history": [{"occurred_at": "…", "from_stage": "…", "to_stage": "…", "actor": "…", "note": "…"}],
  "notes": [{"id": "…", "author": "…", "body": "…", "created_at": "…"}], "notes_count": 0,
  "tasks": [{"id": "…", "title": "…", "status": "…", "due_at": "…" | null, "assignee": "…" | null}],
  "interactions": [{"kind": "…", "direction": "…" | null, "occurred_at": "…", "summary": "…" | null}],
  "legacy_notes": "…" | null }   // legacy_notes: free text from before notes were separate records

// person
{ "id": "…", "full_name": "…", "email": "…" | null, "phone": "…" | null, "job_title": "…" | null,
  "linkedin_url": "…" | null, "notes": "…" | null, "company": {"id": "…", "name": "…"} | null,
  "tags": ["…"], "archived": false, "version": "<opaque>",   // version: single-record responses only
  "open_deals": 0 }

// company
{ "id": "…", "name": "…", "domain": "…" | null, "website": "…" | null, "industry": "…" | null,
  "linkedin_url": "…" | null, "phone": "…" | null, "city": "…" | null, "notes": "…" | null,
  "tags": ["…"], "archived": false, "version": "<opaque>", "open_deals": 0 }

// person and company, single-record responses also carry
"interactions": [{"kind": "…", "direction": "…" | null, "occurred_at": "…", "summary": "…" | null}],
"tasks": [{"id": "…", "title": "…", "status": "…", "due_at": "…" | null, "assignee": "…" | null}],
"deals": [{"id": "…", "name": "…", "pipeline": {"id": "…", "name": "…"} | null, "stage": {"name": "…", "kind": "…"} | null, "status": "…", "amount": "…", "currency": "…"}]   // a stage ref has no id
// and a company also carries "people": [{"id": "…", "full_name": "…", "email": "…", "job_title": "…"}]

// pipeline (live pipelines and stages only by default; in a list every item has "archived": false, and ?archived=include also returns archived ones with true)
{ "id": "…", "name": "…", "currencies": ["USD"],
  "stages": [{ "id": "…", "name": "…", "kind": "…", "position": 0,
    "automations": [{ "key": "inbound-emails", "name": "Inbound emails", "start": "entry" | null,
      "state": "live",
      "cron": { "id": "c1", "key": "inbound-emails", "name": "inbound-emails", "live": true,
                "schedule": "every 1h", "next_run_at": "…" } | null }] }] }

// pipeline-detail (GET/POST/PATCH/archive of one pipeline): the pipeline, plus
{ "version": "<opaque>", "archived": false, "archived_stages": [{"id": "…", "name": "…", "kind": "…"}] }

// deletion preview
{ "entity": "deal" | "person" | "company", "id": "…", "name": "…", "impact": {"<name>": 0, …} }

// search result
{ "entity": "deal" | "person" | "company", "id": "…", "label": "…", "sub": "…" }
```

The company and person nested in a deal are the core record: no `deals` or `people` list, but with `version` and `deal_count`.
List rows are narrower than the detail: company rows omit `website`, `linkedin_url`, `phone`, `notes` and `version`;
person rows omit `linkedin_url`, `notes`, `version` and `deal_count` (they have `open_deals`). No nested lists; a few counts
(`open_deals`, `open_value`, `currencies` on companies). `archived` is also given as `archived_at`.

**Writes.**

- **Strict bodies.** A key that is not in the lists above is 422 with `fields.<key>`: `is not allowed`.
  This differs from tasks on purpose: a typo must not silently drop data. A `PATCH` with none of the
  editable keys is 422 `fields.base`. Only the fields you send change.
- **`version` (optional).** Send the `version` you read. If the record changed since, the answer is 409
  `conflict`, and `details.current` may carry the current record. Omit it and the server uses the current
  version: last writer wins for the fields you sent. `move` takes `from_stage` and the owner, company and
  person routes take `expected` (the value you last saw) the same way: sent, a mismatch is 409 `conflict`;
  omitted, no check.
- **`tags`** replaces the whole list: at most 20, each at most 200 characters. There is no add/remove;
  read, change, write back. Sending `tags` together with other fields is two writes. If the second fails,
  the first stays.
- **Create.** `owner` defaults to the caller. `owner` and `assignee` accept a member's email
  (case-insensitive) or `"me"`; anything else is 422. `company` and `person` on a deal or person are either
  `{id}` of an existing record or the fields of a new one, not both. `pipeline` and `stage` are ids.
- **Move.** Moving a deal to the stage it is already in is a no-op 200.
- **Archive.** `archived: true` archives, `false` restores. Archiving is reversible and keeps the record.
- **Delete.** `DELETE` on a deal, person or company removes it for good. It needs `operator`, and unlike
  archive it **cannot be undone**. First `GET …/deletion_preview`: `impact` is an object of counts of what
  goes with the record (for example linked tasks, notes or interactions). The keys are chosen by the
  server and may change, so treat the ones above as examples, not a closed list, and show a person all of
  them. `DELETE` answers 204. A record that cannot be deleted right now is refused with 409 `conflict` or
  422 (`message` says why). An unknown id is 404.
- **Unlink.** `DELETE …/deals/:id/company` and `…/person` detach the linked record and return the deal.
  The linked record itself is kept. A deal that is already unlinked answers 200 and changes nothing.
  `expected` (optional) is the id you last saw linked; if something else is linked now, the answer is
  409 `conflict`. Omitted, no check; a blank `?expected=` is 422 `fields.expected`.
- **Pipelines.** Reading one is open to any member; create, update and archive need `operator`. `stages`
  on `PATCH` is the full, ordered list of live stages: existing stages by `id`, new ones without. A
  live stage that is missing from the list must appear in `removals` as `{stage, move_to}` where
  `move_to` is a stage that stays live (its deals move there); otherwise 422. `kind` is `open`, `won` or
  `lost`, and a pipeline keeps at least one stage. Removed stages show up in `archived_stages`;
  `restores` takes their ids. `version` works as above. `GET /crm/pipelines` lists live pipelines;
  `?archived=include` adds archived ones. Every list item carries `archived` (`false` unless it is an archived one). A `PATCH`
  with no editable key is 422 `fields.base`; an unknown key inside a `stages[]` or `removals[]` row is 422.
- **Stage automations.** `GET /pipelines` and `GET /pipelines/:id` include `automations` on every stage.
  Each row has the machine's `key`, `name`, `start`, `state` and `cron` (`id`, `key`, `name`, `live`,
  `schedule`, `next_run_at`). A missing cron is `null`. An older machine's single `automation` field comes
  back as a one-element list. Definitions stay on the agent machine.
  `POST /deals/:id/automation_pause` and `…/automation_resume` take `{automation?: key, all?: true}` and
  answer 200 `{data:{state}}`. `automation` is a key matching `^[a-z0-9][a-z0-9-]{0,63}$`. `all: true`
  pauses every pausable automation, or resumes every paused one. With neither, the server acts on the
  deal's only matching automation. A `note` is rejected: any key other than `automation` and `all` is
  400 `bad_request`, as is a non-string `automation` or a non-boolean `all`.
  `POST /deals/:id/automation_run` takes `{automation?: key}` (`all` is 400) and answers
  202 `{data:{state:"triggered", run}}` when the current-stage automation's live cron is queued. `run` is
  the [CronRun receipt](#crons). 200 `{data:{state:"cron_paused"}}` when there is no live cron to trigger.
  409 `already_running` sends no run. 409 `not_queued` includes `details.run`, the failed receipt.
  Poll `GET /crons/:cron_id/runs` from `page=1`, following `more`, until that run's `state` is `ok`,
  `error` or `unknown`.
  All three apply to the deal's current stage, not a stage id. Any member and their agent-turn token
  may call them. This is separate from `POST /crons/:id/run`, which needs an operator or the cron's owner.
  Other 409s: `invalid_transition`, `automation_required`, `deal_archived`, `deal_closed`,
  `pipeline_archived`. 503 `crm_upgrading`. 502 `crm_unavailable` or `machine_unavailable`. 404 `not_found`
  for an unknown deal or automation, and for a non-member.
- **Tasks.** A task can hang off a deal, a person or a company. `POST` on `/people/:id/tasks` or
  `/companies/:id/tasks` takes `{title, due_at?, assignee?}` (assignee as for deals) and returns the
  record's detail with 201. `PATCH /crm/tasks/:task_id {done}` marks any task done or open by its id and
  returns that task; the deal-scoped route above keeps working. Person and company detail list at most 10 open
  tasks, so the new task may not appear in the 201.

Extra CRM errors: 409 `crm_not_set_up` (the organization has no CRM yet), 503 `crm_unavailable` (try again
after `Retry-After` seconds), 409 `conflict` (above), plus the existing 409 `machine_needs_update` and 503
`machine_not_ready`. While the organization's agent machine has not been updated, only person/company task
create and the org-wide `PATCH /crm/tasks/:task_id` answer 409 `machine_needs_update`; every other CRM route
works. Try again later. A 422 for a duplicate carries `details.existing`. A 503 `machine_not_ready` after a
write may carry `details.saved` (true: the change may already be saved) and `details.id` (on create). When
`saved` is true no `Retry-After` is sent and you must not retry blindly: read the record first. A create sent
with an `Idempotency-Key` does not change that: with `saved` true, follow the message, which says whether a
retry with the same key is safe (the agent machine confirmed it stored the key) or to read the record
(`details.id`) and not repeat the request. Without `saved` (network error, timeout), look for the record first
and retry with the same key if it is missing (below).

## Idempotent creates

Send `Idempotency-Key: <key>` on a CRM create to make a retry safe. The key is 1–128 characters of
`[A-Za-z0-9_.:-]`; a random UUID is a good one. It is accepted on:

```
POST /orgs/:org/crm/deals            POST /orgs/:org/crm/deals/:id/notes
POST /orgs/:org/crm/people           POST /orgs/:org/crm/deals/:id/tasks
POST /orgs/:org/crm/companies        POST /orgs/:org/crm/people/:id/tasks
POST /orgs/:org/crm/pipelines        POST /orgs/:org/crm/companies/:id/tasks
```

- **Replay.** The same key on the same route with the same body returns the original success (201 and
  the current detail) with the response header `Idempotent-Replayed: true`, and creates nothing.
- **Whole creates.** A deal created together with a new `company` or `person` is idempotent as a whole:
  a replay never makes a second company or person.
- **Mistakes.** A malformed key is 422 with `fields.idempotency_key`. The same key used for a different
  route or body is 422 with `fields.idempotency_key: ["was already used for a different request"]`.
- **Expiry.** A key is remembered for 24 hours; after that it is treated as new.
- **No header, no change.** Without the header a create behaves as before, and repeating it creates
  another record.
- **Not updated yet.** A machine on an older version (or whose CRM upgrade did not apply) ignores the key, and
  the create answers with `Idempotency-Key-Honored: false`. The 503 message "retry with the same Idempotency-Key"
  is only safe where keys are honoured: if a previous successful create in that organization came back with
  `Idempotency-Key-Honored: false`, read the record before retrying. Keys are scoped to the organization, not the user.
- **Person with a new company.** A person create with an inline new company runs two keyed steps (the company's
  key is derived from yours). If your key was already used for a different request, the company may already be
  saved before the 422; that 422 then carries `details.saved` and `details.id`.
- **Unsure outcome.** A 503 `machine_not_ready` with `details.saved` and a key sent means the create may or
  may not have happened. When `saved` is true, follow the message: it says whether a retry with the same
  `Idempotency-Key` is safe or to read the record (`details.id`) and not repeat the request; a machine that
  has not been updated does not store the key. Scripts should always send their own key, since a generated one
  cannot be recovered afterwards. Without `saved` (network error, timeout), look for the record first and
  retry with the same key only if it is missing.

## Subscriptions

Subscriptions send task events to your URL ([Receiving events](#receiving-events)). **Every route here
needs `operator`, reads included**: a subscriber URL can itself be a secret. A member who is not an operator
gets 403 `forbidden` on every route here, even for an id that does not exist. For an operator, an unknown
id is 404.

```
GET    /orgs/:org/subscriptions                       → {data:[sub]}
GET    /orgs/:org/subscriptions/:id                   → {data:sub}
POST   /orgs/:org/subscriptions  {name, url, events}  → 201 {data:sub, secret}
PATCH  /orgs/:org/subscriptions/:id {name?, url?, events?, active?} → {data:sub}
DELETE /orgs/:org/subscriptions/:id                   → 204
POST   /orgs/:org/subscriptions/:id/rotate_secret     → {data:sub, secret}
POST   /orgs/:org/subscriptions/:id/ping              → {data:{delivered, status, error}}
GET    /orgs/:org/event_types                         → {data:["task.created", …]}   (any member)
```

```jsonc
// sub
{ "id": "sub_…", "name": "…", "url": "https://…", "events": ["task.completed"], "active": true,
  "created_by": {"id": "u_12", "name": "…"} | null, "last_delivery_at": "…" | null,
  "last_delivery_status": 200 | 0 | null,    // 0: no HTTP answer (network error or timeout)
  "consecutive_failures": 0, "created_at": "…" }
```

- `events` is a non-empty list of types from `GET /event_types` (the seven `task.*` types), or `["*"]` for
  all of them. An unknown type is 422 `fields.events`; so is `"ping"`, which is not subscribable. A `url` that is not `https`, or that points at a private address, is 422
  `fields.url`.
- At most 10 subscriptions per organization (422 `fields.base`).
- The `secret` is returned once, on create and on `rotate_secret`, and cannot be read again. Rotating
  replaces it; do not rely on the old secret still working.
- `ping` sends one `ping` event synchronously and makes a single attempt. It is delivered whatever `events`
  says and does not change `consecutive_failures`. The answer is `delivered` (a 2xx came back), the HTTP
  `status` (`null` on a network failure) and a short `error` string (or `null`): `HTTP <n>`, `timeout`,
  `could not connect`, `TLS error` or `address not allowed or not found`. The ping event has `week: null`,
  `actor: null` and `data: {}`. One ping runs at a time, and at most 6 a minute per subscription; beyond
  that it is 429 `rate_limited` with `Retry-After`.
- `PATCH` with `active: true` re-enables a subscription and resets `consecutive_failures` to 0.

## Receiving events

When a task on the weekly board changes (from the app, the API or an agent), Olympus sends a signed JSON
`POST` to the `url` of every active subscription that wants that event.

**Event types.**

| type | fires when |
|---|---|
| `task.created` | a task is added (alone: no `task.updated`) |
| `task.updated` | any change to an existing task: text, description, section, tags, flags, assignee, done, subtasks, delegation |
| `task.completed` | a task becomes done (also sends `task.updated`) |
| `task.reopened` | a done task is reopened (also sends `task.updated`) |
| `task.assigned` | the assignee changes, including to nobody (also sends `task.updated`) |
| `task.delegated` | `delegated_to` becomes non-null (also sends `task.updated`) |
| `task.deleted` | a task is deleted (alone: no `task.updated`) |
| `ping` | not subscribable and not in `GET /event_types`; only sent by the `ping` endpoint |

The specific types are sent in addition to `task.updated`, so subscribe to what you want. Reordering alone
sends nothing. A change to a subtask is a `task.updated` of the parent task, with `changes.subtasks`. A
new week being filled in with carried-over tasks sends nothing. One write sends at most one event per
task and type, after it has been saved.

**Request.**

- `Content-Type: application/json`
- `User-Agent: Olympus-Webhooks/1`
- `X-Olympus-Event`: the event type.
- `X-Request-ID`: the event id (`evt_…`). The same on every retry of that event.
- `X-Webhook-Timestamp`: unix time in seconds, fresh on every attempt.
- `X-Webhook-Signature-V2`: hex HMAC-SHA256 of `<timestamp>.<raw body>`, keyed with the subscription's secret.

```jsonc
{ "id": "evt_…", "type": "task.completed", "created_at": "2026-10-12T15:04:05Z",
  "organization": {"slug": "acme"},
  "subscription": "sub_…",
  "actor": {"id": "u_12", "name": "Ann Lee", "kind": "user"} | null,   // null when unknown (and on ping)
  "week": "2026-10-12",   // null on ping
  "data": {
    "task": {…},      // the task item, as GET /orgs/:org/tasks/:id returns it; for task.deleted, its last state
    "changes": {"done": {"from": false, "to": true}}   // {field: {from, to}}; omitted on created and deleted
  } }
```

`changes` uses the API field names (`text`, `description`, `section`, `done`, `assignee` as a person id or
`null`, `tags`, `today`, `one_thing`, `delegated_to`). Subtask changes read
`"subtasks": {"added": [id…], "removed": [id…], "updated": [id…]}`. A `ping` has `data: {}`. The body is
UTF-8 JSON of at most 256 KB; if it would be larger, `description` fields are truncated to fit.

**Delivery.**

- One request per event and subscription. Timeouts: 5 s to connect, 10 s to read. Redirects are not
  followed; a 3xx counts as a failure. Any 2xx is success.
- Network errors, timeouts, 408, 429 and 5xx are retried, up to 6 attempts in all, with a growing delay
  (roughly n⁴ × 3 s, about 49 minutes across the 6 attempts). Any other 4xx is not retried.
- Delivery is at-least-once: every saved task change produces its events. They are stored together with the
  change and re-sent if queueing fails; an event that still cannot be queued is dropped only after 24 hours.
- Duplicates are possible: dedupe on `X-Request-ID` and keep the ids you have seen for at least 25 hours
  (longer if you can).
- Events can arrive late (around 10 minutes) after a server problem, and out of order; order is not
  guaranteed.
- After 20 failed events in a row the subscription is switched off (`active: false`). Re-enable it with
  `PATCH` `active: true`, which resets the counter. A success resets it too.
- URLs must be `https`. Private, loopback, link-local and cloud-metadata addresses are refused when sending.

**Verify every request** before trusting it: compute the HMAC over `<timestamp>.<raw body>` with your
secret, compare in constant time, and reject timestamps more than about 300 seconds from your clock. Use
the raw bytes you received, not re-serialised JSON.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

// headers: lower-cased names (Node's req.headers); rawBody: the exact bytes received.
export function verify(secret, headers, rawBody, toleranceSeconds = 300) {
  const ts = headers["x-webhook-timestamp"];
  const sig = headers["x-webhook-signature-v2"] ?? "";
  if (!/^\d+$/.test(ts ?? "")) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > toleranceSeconds) return false;
  const want = createHmac("sha256", secret).update(`${ts}.`).update(rawBody).digest();
  const got = Buffer.from(sig, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}
```
