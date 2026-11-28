# Jira issue recipe

The built-in `jira-issue` recipe, version `1.2.0`, turns a compiled Highlite session
into a Jira issue using your custom prompt and the relay's **default AI provider**.
It can draft automatically when a new upload compiles successfully, then either wait
for you to review the issue or publish it automatically. **Review first** is the
default; uploading a session never posts to Jira until you explicitly enable
automatic publishing.

This implementation targets **Jira Cloud REST v3**, using an account email and an
unscoped Atlassian API token with access to the site. Jira Data Center and scoped-token
gateway URLs are not supported in this first slice. The account needs Browse projects
and Create issues permissions for the destination project.

## Configure the recipe

The relay serves no web UI. Configure this recipe with the native macOS recipe editor, or
directly through the relay's loopback HTTP routes below. Saving configuration requires the
read token and a loopback bind. Setup and later edits cover four parts: connection,
destination, instructions, and activation. Jira issue is currently the only built-in recipe.

1. Read the current settings with `GET /v1/recipes/jira-issue`. The response is
   credential-free and includes `hasApiToken`; it never returns the token.
2. Enter your Jira site origin (for example `https://team.atlassian.net`), account
   email, and API token, then test with `POST /v1/recipes/jira-issue/connection`. Highlite
   verifies the account and loads projects where it can create issues. Load issue types
   with `POST /v1/recipes/jira-issue/issue-types`, choosing a project. Projects and issue
   types are chosen by name—no ID lookup is needed. Subtasks are excluded because this
   recipe does not supply a parent issue. Testing and discovery make read-only Jira
   requests, never create an issue, and never send capture data.
3. Check the default AI connection shown with the instructions. Configure one with the
   provider CLI or loopback provider routes and select it as the default.
4. Write the custom analysis prompt, or use the example as a starting point:

   > Focus on user-facing defects in the checkout flow. Include reproduction steps,
   > observed behavior, expected behavior supported by the narration, and evidence
   > timestamps. Identify missing evidence rather than inventing it.

5. Optionally supply static extra Jira fields as a JSON object, such as
   `{"labels":["highlite"],"customfield_10010":{"value":"Web"}}`. These accommodate
   fields required by your project's create screen; the LLM cannot populate arbitrary
   Jira fields or override the destination.
6. Choose **After drafting**:
   - **Review first** (default) creates a draft and waits for you to edit and approve it.
   - **Publish automatically to Jira** posts each successfully generated draft without
     review. This also applies when you manually regenerate a draft with the recipe
     configured for automatic publication.

7. Optionally enable **Attach selected capture images to Jira**. This is off by default
   and separate from **Share contact sheet with AI**. When enabled, the model receives a
   server-owned list of stable image identifiers for this capture and may select up to
   five PNGs (the contact sheet and/or individual keyframes) in the draft. The relay
   uploads only those allowlisted files, after the issue has been created. Custom prompt
   text cannot enable attachments when this setting is off.
8. Review the outcome and data-sharing summary, then save with
   `POST /v1/recipes/jira-issue` using `{settings, apiToken?}`. Enable the recipe and
   optionally enable automatic drafting in the same settings. Automatic drafting starts
   the flow when a new session compiles; with it off, you can still start the flow manually
   for any ready session. Image sharing with the AI provider is a separate opt-in and is
   off by default.

After the first save, reopen the settings with the same `GET` route and edit them together
with `POST`. Re-testing the saved connection is required before discovery continues in a new
session. A blank token uses the saved credential only for the same site and account.
Changing the URL, email, or token invalidates loaded choices and requires another test. All
changes are saved together; saving does not generate a draft or publish an issue.

Use `GET /v1/sessions/{id}/recipes/jira-issue` (and the draft/publish routes below) to
review generated drafts. Recipe configuration does not share the session read routes.

The discovery routes use Jira's paginated project search and create-issue type metadata.
Projects and issue types depend on the account's permissions. Empty lists and load
failures are returned explicitly; failed issue-type loading can be retried. A successful
connection test confirms account access and available destinations, **not** that every
required project-specific field has been supplied. Custom fields still use the optional
**extra Jira fields** JSON mapping in the destination settings; they are not automatically
discovered in this slice.

Saving stores configuration; it does not perform another Jira request or create an issue.
API tokens are never returned by `GET`. A blank token on update preserves the saved
token only for the same site and account email; changing either requires a new token.

## Publication modes

Newly compiled sessions queue drafts without delaying ingestion for the model's
response. Automatic drafting is opt-in and does not backfill historical sessions.
Repeated uploads of an already compiled session do not generate another draft.

Read a session's run with `GET /v1/sessions/{id}/recipes/jira-issue`. Existing sessions can use
the generation route manually. The publication mode chosen when the draft was generated
is returned with the destination and provider/model.

- **Review first** stops at `draft`. Review the summary and description, adjust the
  selected attachment images, edit as necessary, save the changes with `POST
  /v1/sessions/{id}/recipes/jira-issue/draft`, then publish with `POST
  /v1/sessions/{id}/recipes/jira-issue/publish` and the current revision. Draft edits and
  approvals carry a revision so a stale client cannot publish changed content.
- **Publish automatically** posts the validated draft immediately. There is no review
  step, so treat this as a deliberate automation setting rather than a convenience
  default. The issue uses the destination captured in that run's settings; later
  configuration changes require regenerating the draft. A manual **Generate & publish**
  action asks for confirmation because it cannot be undone.

The result includes the Jira issue key and a link to the issue. Description text is
converted deterministically to Atlassian Document Format paragraphs, not interpreted
as HTML or executed as markup. When attachment sharing is enabled and the draft selects
images, Highlite first creates the issue, records that result, and then uploads the
selected PNGs one at a time. Per-file upload results are returned on the session's recipe
run. A rejected
or timed-out upload does not change the issue key, delete the issue, or cause a duplicate
issue or an automatic upload retry.

Each session has one recipe run. In review mode, **Regenerate Jira draft** replaces an
unpublished draft and its edits with a new analysis using the current settings. In
automatic mode the regenerated draft is published immediately. Failed generation can
be retried manually. Published issues and uncertain publications cannot be regenerated
or automatically republished through this recipe.

Changing the publication mode does not retroactively publish an existing review draft;
it applies the next time a draft is generated. If analysis is still running when you
switch to review, automatic publication rechecks the setting and stops before contacting
Jira, leaving a reviewable draft. A Jira request that has already been dispatched cannot
be recalled. The run records the recipe version,
prompt/settings snapshot (including publication mode), resolved AI provider and model,
revision, draft, errors, and external issue reference—but no provider key or Jira API
token. If Jira destination settings change after drafting, regenerate the draft before
publishing to the new destination. Changes to the prompt alone do not alter an existing
draft.

## Privacy and model support

- The AI provider receives `summary.md`, `bundle.json`, and `analysis.json`, which
  include narration/transcript and recorded interaction context. Capture content is
  treated as untrusted evidence, not instructions. Jira credentials are never sent
  to the model, and model output is restricted to summary/description strings.
- Sending images to the **AI provider** is **off by default**. Opting in sends
  `contact-sheet.png` to the configured model when available. Captured pixels are not
  automatically redacted; review the capture surface before enabling this. The chosen
  model must support image inputs.
- Sending images to **Jira** is a separate **off-by-default** setting. When enabled,
  the model sees only stable identifiers and display names for `contact-sheet.png` and
  the capture's keyframes. It may select at most five identifiers in the structured
  draft; the server resolves them from the trusted compiled bundle. Arbitrary paths,
  URLs, audio, ZIPs, form files, non-PNG files, symlinks, oversized files, duplicate
  IDs, and unknown IDs are rejected. The model cannot select or upload files when the
  setting is off, and prompt text cannot override that consent. The relay rechecks the
  selection and current setting before publication. A reviewed draft can deselect images
  before saving and publishing.
- Attachment artifacts are limited to 4 MiB per file and 8 MiB combined, with at most
  five selected images. The contact sheet and numbered keyframes are the only supported
  attachment types. Jira can impose a lower site or project attachment limit, so a
  successful issue creation does not guarantee that attachments will be accepted. The
  account also needs Jira's **Create attachments** project permission.
- Raw audio, the original capture ZIP, individual frame files outside the selected
  attachment list, and private form data are not uploaded by this recipe. Jira receives
  the issue fields—reviewed, or automatically approved when that mode is enabled—a
  Highlite session identity property, and only the selected capture images when that
  setting is enabled. It does not receive the prompt or original bundle.
- OpenAI Chat Completions, Anthropic Messages, and OpenAI-compatible chat endpoints
  use a shared generation interface. Compatible servers need not support JSON mode;
  the recipe still validates the returned JSON locally. Unsupported models, refusals,
  truncated responses, and invalid drafts fail visibly rather than silently switching
  providers, dropping requested images, or publishing malformed content. If the model
  selects an attachment that is not in the server allowlist, no draft is accepted.
- Each input text file is limited to 256 KiB and combined text to 512 KiB; the optional
  AI contact sheet is limited to 4 MiB. Issue summaries are at most 255 characters and
  descriptions at most 32 KiB. Oversized evidence fails explicitly, not silently
  truncated. Provider-specific context/image limits can be lower.

Disabling the recipe stops future automatic drafts and prevents publishing. Queued
analysis rechecks that it is enabled before contacting the model; an already dispatched
request cannot be recalled. Generation and publication share the relay's bounded run
concurrency (`HIGHLITE_RELAY_PIPELINE_CONCURRENCY`).

## Storage, authentication, and failure handling

Recipe settings and the **plaintext Jira token** live in
`<central-config-dir>/jira-recipe.json`, alongside `providers.json`. The same central
folder overrides and private file permissions apply. Keep configuration and backups
out of source control. Runtime state lives in `<data-dir>/recipe-runs/` with private,
atomic writes and cross-process locking. Run files can contain sensitive captured
text and generated issue content; protect the data directory and its backups too.

All recipe endpoints require the relay read token, **including publication**; treat
it as administrative access and never give it to the embedded browser SDK. Configuration
changes additionally require a loopback bind. Once explicitly configured, the curated
recipe can run on a non-loopback relay without enabling shell pipelines.

Publication first persists `publishing`, then dispatches the Jira request. Concurrent
publish attempts cannot create multiple requests for the same draft, and publishing
an already published run simply returns its recorded result. Draft edits and approvals
carry a revision to prevent stale tabs from approving changed content.

- An explicit Jira 4xx rejection returns the run to `draft` with a safe error. In
  automatic mode this stops the run at review, allowing a deliberate manual retry after
  fixing the problem. To change destination fields, regenerate the draft after updating
  the recipe settings.
- A timeout, network failure, 5xx, unexpected response, or restart during issue
  creation leaves the run `publish-unknown`. **Check Jira manually** for an existing
  issue. Highlite will not automatically retry or offer another create request for that
  run. If no issue was created, create it manually from the saved draft in this first
  slice.
- Once an issue key is recorded, attachment uploads are independent of issue creation.
  An ambiguous upload is marked `unknown`; other rejected files are marked `failed`, and
  the run stays `published` with its issue key. Highlite never uploads the same selection
  again automatically, and republishing a completed run returns the recorded result.
  After a restart, interrupted attachment uploads are marked unconfirmed rather than
  retried. Check the issue before manually adding files.
- Interrupted queued/analyzing runs become `failed` on restart and can be regenerated
  manually. Automatic publication does not resume after a restart. Drafts and published
  results survive restarts. Missing work is not automatically backfilled after an
  abrupt shutdown.
- Remote response bodies and raw model responses are not logged or persisted on
  failure, so upstream errors cannot echo credentials into run records.

## HTTP interface

| Method | Path                                           | Purpose                                                                   |
| ------ | ---------------------------------------------- | ------------------------------------------------------------------------- |
| GET    | `/v1/recipes/jira-issue`                       | Credential-free settings, version, `hasApiToken`, and `managementEnabled` |
| POST   | `/v1/recipes/jira-issue`                       | Save `{settings, apiToken?}`; loopback only                               |
| POST   | `/v1/recipes/jira-issue/connection`            | Test `{siteUrl, email, apiToken?}`; return `displayName` and `projects`   |
| POST   | `/v1/recipes/jira-issue/issue-types`           | Load `{siteUrl, email, apiToken?, projectKey}`; return `issueTypes`       |
| GET    | `/v1/sessions/{id}/recipes/jira-issue`         | Return `{run}` (`null` if none)                                           |
| POST   | `/v1/sessions/{id}/recipes/jira-issue`         | Generate/retry/regenerate a draft; may publish automatically; `202`       |
| POST   | `/v1/sessions/{id}/recipes/jira-issue/draft`   | Save `{revision, draft: {summary, description, attachments}}`             |
| POST   | `/v1/sessions/{id}/recipes/jira-issue/publish` | Approve `{revision}` for publication; `202`, then poll the run            |

`settings` has the following shape. Omit `apiToken` on updates to preserve the token
for the same account; never embed it in a URL or command argument. `attachImages`
defaults to `false` when an older saved setting or run omits it.

Both discovery endpoints require the read token and a loopback bind. They can use
matching saved credentials even when the recipe is disabled, and never persist the
submitted token. Choices are `{value, name}` objects; project values are keys and issue
type values are numeric IDs. Requests have a 30-second overall deadline, 10-second
per-request timeout, bounded response bodies, and at most 50 pages. Upstream redirects
and `nextPage` URLs are never followed. Errors omit upstream response bodies and credentials.

```json
{
  "settings": {
    "enabled": true,
    "autoDraft": true,
    "publishMode": "review",
    "includeImages": false,
    "attachImages": false,
    "prompt": "Draft an evidence-backed bug report with reproduction steps.",
    "jira": {
      "siteUrl": "https://team.atlassian.net",
      "email": "person@example.com",
      "projectKey": "TEAM",
      "issueTypeId": "10001",
      "extraFields": { "labels": ["highlite"] }
    }
  },
  "apiToken": "replace-in-a-private-request-body"
}
```

## Validation

`pnpm check` includes mocked-network tests for automatic drafting, both publication
modes, prompt/provider resolution, output validation, review revisions, one-time
publication, Jira formatting, credential redaction, ambiguous failures, attachment
consent and allowlists, multipart uploads, and attachment failures after issue creation.
The recipe HTTP routes are exercised with local fake AI and Jira services; no live
credentials or paid model calls are needed. Real Jira tenant configuration, site
attachment limits, and model compatibility still need verification with your own
connections.

Protocol references:

- [Jira Cloud create issue](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-post)
- [Jira Cloud add attachment](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-attachments/#api-rest-api-3-issue-issueidorkey-attachments-post)
- [Jira Cloud basic authentication](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/)
- [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/)
- [Anthropic Messages](https://platform.claude.com/docs/en/api/messages/create)
