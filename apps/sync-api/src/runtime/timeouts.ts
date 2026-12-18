/**
 * The server's I/O timeout ladder, in ONE file.
 *
 * Every bound lives here, together, so the question that matters is answerable by reading: *is the
 * outer budget longer than the inner one?* A request budget shorter than the object-store budget
 * turns a slow-but-working store into truncated requests; an object-store call with no budget at
 * all turns a half-open store into a held socket and a leaked worker. One file keeps the ordering
 * visible, and `timeouts.test.ts` asserts it rather than leaving it to a reviewer's arithmetic.
 *
 * The ladder, innermost first:
 *
 * ```
 *   S3 connect (3 s) < S3 socket (10 s) < S3 command (20 s)
 *                    < handler budget (60 s) < socket idle (90 s) < request receipt (180 s)
 *
 *   S3 health probe (5 s) — deliberately OFF the ladder, see below
 * ```
 *
 * These are constants, not environment variables, on purpose: they are engineering bounds, not
 * deployment policy, and every knob added to `.env.prod` is a knob an operator can set wrong
 * (the `ATTACHMENT_PURGE_CONCURRENCY` note in `storage/attachmentPurge.ts`). Postgres
 * bounds stay where they already are — `db.ts` `statement_timeout` (30 s) and `lock_timeout`
 * (10 s) — because those are SET on the connection, not applied by us.
 */

/**
 * TCP + TLS handshake to the object store. RustFS sits on the internal Docker network, so a
 * handshake that has not completed in three seconds is not slow, it is gone.
 */
export const S3_CONNECT_TIMEOUT_MS = 3_000

/**
 * Socket inactivity within ONE HTTP attempt to the object store. This is what a half-open RustFS
 * actually looks like: the connection is established, the request is written, and no byte ever
 * comes back. Ten seconds is well above a healthy `HeadObject` (single-digit ms on the same host)
 * and well below anything a clinician would wait through.
 */
export const S3_SOCKET_TIMEOUT_MS = 10_000

/**
 * Wall-clock budget for one object-store command, INCLUDING the SDK's internal retries.
 *
 * `S3_SOCKET_TIMEOUT_MS` bounds one attempt; the SDK retries by default, so attempts multiply and
 * the socket timeout alone does not bound the call a handler is awaiting. This is the bound that
 * does, and it is enforced by us (`withS3Deadline`) rather than by the SDK — see that function for
 * why a dependency honouring an abort signal is not something to take on faith.
 */
export const S3_COMMAND_TIMEOUT_MS = 20_000

/**
 * Budget for the object-store reachability probe behind `/api/v1/health`.
 *
 * Shorter than `S3_COMMAND_TIMEOUT_MS` and deliberately so: this endpoint is the container
 * healthcheck and the one surface an operator's external monitor polls. A probe that waits the
 * full command budget makes a dead store look like a dead API — the healthcheck times out, the
 * orchestrator restarts a process whose only fault was an honest report. Five seconds answers
 * `down` while the request is still cheap.
 */
export const S3_HEALTH_TIMEOUT_MS = 5_000

/**
 * How long a HANDLER may run, once the request has been fully received.
 *
 * Enforced in application code (`requestDeadline`), not by Node. That is not a stylistic choice:
 * Node's `requestTimeout` covers *receiving* the request and stops applying the moment the last
 * body byte arrives, so a handler stuck on non-SQL I/O afterwards is bounded by nothing at all — a
 * never-resolving handler under `serverOptions.requestTimeout` alone holds its socket indefinitely.
 *
 * A middleware also gives the client something to read: a `request.timeout` problem document with
 * a trace id and a `Retry-After`, instead of a socket that vanishes. Fail-closed, and legible.
 *
 * 60 s is three times the object-store command budget and twice the 30 s SQL `statement_timeout`,
 * so no healthy request comes near it. An Art. 17 erasure fanning out object deletes eight at a
 * time (`ATTACHMENT_PURGE_CONCURRENCY`) finishes in milliseconds per object against a healthy
 * store — and against a sick one it SHOULD hit this bound and report the purge incomplete, which
 * is the fail-closed answer, not a regression.
 *
 * Must stay strictly greater than `S3_COMMAND_TIMEOUT_MS`: otherwise a stalled store would be cut
 * off before its own budget produced the typed failure the purge accounting depends on.
 */
export const HTTP_HANDLER_TIMEOUT_MS = 60_000

/**
 * Socket INACTIVITY bound (`server.timeout`), Node's default being none at all.
 *
 * Covers the case the handler budget cannot: a client that stops reading half-way through a
 * response, holding the socket and the worker writing to it. Bytes flowing in either direction
 * reset it, so an upload in progress is never cut.
 *
 * Strictly above `HTTP_HANDLER_TIMEOUT_MS` and above the product-assistant handler budget
 * (`ASSISTANT_HANDLER_TIMEOUT_MS` in `assistant/config.ts`), because a handler that is computing
 * or waiting on a local model is a socket over which nothing is flowing: set below those budgets,
 * this would kill legitimate work.
 */
export const HTTP_SOCKET_IDLE_TIMEOUT_MS = 180_000

/**
 * How long the client has to finish SENDING one request, headers and body (`requestTimeout`).
 *
 * Generous on purpose, and this is where §6 outranks tidiness: a push body is capped at 2 MiB
 * (`SYNC_LIMITS.maxPushBodyBytes`) and the product is built for clinics on weak, intermittent
 * links. 180 s still uploads a full batch at under 100 kbit/s, while replacing Node's 300 s
 * default with something finite. Slowloris is handled by `HTTP_HEADERS_TIMEOUT_MS` below, which
 * needs no such allowance.
 *
 * One honest caveat: Node does not arm a timer per request — it sweeps open connections every
 * `connectionsCheckingInterval` (30 s by default), so this bound really enforces somewhere in
 * 180–210 s. Left at the default deliberately; a shorter sweep buys precision nothing here needs
 * and costs a wakeup.
 */
export const HTTP_REQUEST_TIMEOUT_MS = 180_000

/**
 * How long the server will wait for a client to finish sending its request HEADERS.
 *
 * Slowloris protection, and unrelated to how long a handler may run. Node requires this to be
 * below `requestTimeout` when both are set; 20 s is far more than any real client needs and far
 * less than the request budget.
 */
export const HTTP_HEADERS_TIMEOUT_MS = 20_000

/**
 * The `Retry-After` of a `database.unavailable`. Not a timeout, but the same family of bound: long
 * enough for PostgreSQL to restart, short enough that nobody waits for a server that is back.
 */
export const DATABASE_RETRY_AFTER_SEC = 10
