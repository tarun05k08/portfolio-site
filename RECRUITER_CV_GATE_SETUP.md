# Recruiter CV request gate

The GitHub Pages site is public, so the CV must stay in a private Cloudflare R2 bucket. The public page collects the minimum request details, verifies control of the submitted email address, and sends a one-time review link to Tarun. The notification email contains a review token, not the applicant's profile details; those are displayed as escaped text in the review page. A person must manually review and approve each request before the Worker emails a one-time download link.

Email verification **does not verify recruiter identity or employer**. Confirm the recruiter, company, job opening and need for the CV independently using official company channels. The form asks only for name, work email, company, LinkedIn profile, job/company URL and consent. It must not be used to request identity documents, payment, financial information or passwords.

## What is not configured yet

- Cloudflare account resources: Worker, D1 database and private R2 bucket.
- A verified email-sending domain/provider. The Worker is currently configured for the Resend API, but no Resend account, API key or verified sender has been supplied.
- Cloudflare secrets and actual account/database/Worker identifiers.
- The Worker API URL in `recruiter-verification.html`.
- A privacy notice approved for the chosen service providers and applicable jurisdiction.

Until configured, the form intentionally stays disabled and directs applicants to contact Tarun. Do not publish a direct PDF link as a workaround.

## Provision Cloudflare resources

Install Node.js, then install the pinned-major Wrangler dependency and authenticate from a trusted local terminal. Keep credentials out of Git, chat messages and browser JavaScript.

```sh
npm install
npx wrangler login
npx wrangler d1 create tarun-recruiter-cv-gate
npx wrangler r2 bucket create tarun-private-cv
```

Copy the D1 database identifier from the create output into `wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`. Create and verify a sender domain with Resend, then set the real sender in `EMAIL_FROM`. Set `WORKER_URL` to the actual Worker origin after the first deployment.

Apply the schema:

```sh
npx wrangler d1 migrations apply tarun-recruiter-cv-gate --remote
```

Copy the latest CV PDF to the locally ignored `assets/Tarun_Karmakar_CV.pdf` path (never force-add it), then upload that private copy directly to R2:

```sh
npx wrangler r2 object put tarun-private-cv/resume/Tarun_Karmakar_CV.pdf \
  --file "assets/Tarun_Karmakar_CV.pdf"
```

Set secrets interactively in the trusted terminal; do not put their values in `wrangler.toml`:

```sh
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put TOKEN_SECRET
npx wrangler secret put OWNER_EMAIL
```

Use a unique, randomly generated secret of at least 32 characters for `TOKEN_SECRET`. Enter secrets only into Wrangler's secure terminal prompt. Configure `RESEND_API_KEY` from the verified Resend account and enter the email address that should receive review requests for `OWNER_EMAIL`.

Deploy once, note the Worker URL from Wrangler, update `WORKER_URL` in `wrangler.toml`, and set the `gate-api-url` meta value in `recruiter-verification.html` to that Worker origin, for example `https://tarun-recruiter-cv-gate.<your-subdomain>.workers.dev`. Check the values of `SITE_ORIGIN` and `SITE_URL` against the final GitHub Pages origin/path. Then deploy again:

```sh
npx wrangler deploy
```

Test `GET /health`, the email-code flow, owner notification, expired/invalid codes, manual approval and rejection, one-time download, cross-origin rejection and the 30-day cleanup before enabling access. Request details are scheduled for deletion from D1 within 30 days. Keyed IP hashes used for rate limiting are deleted within one day; expired tokens are cleaned hourly. Check Cloudflare and Resend retention/logging settings, including retention of email addresses and messages, and obtain appropriate privacy/legal review before accepting real recruiter details.

## Publish only after verification

The site remains on the feature branch until the Worker, verified email sender, private R2 object, CORS origin and complete approval/download flow are configured and tested. Afterward, review the final diff, merge the feature branch to `main`, and confirm GitHub Pages serves the request form while the CV URL remains private and inaccessible without an approved one-time token.

The resulting check is a cautious manual-review workflow, not an automated identity-verification service. Do not claim that it can prove someone is genuine or prevent all fraud.
