import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

const siteOrigin = 'https://tarun05k08.github.io';

test('health endpoint responds without revealing service configuration', async () => {
  const response = await worker.fetch(new Request('https://worker.example/health'), {}, {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('API rejects requests from an unapproved origin', async () => {
  const response = await worker.fetch(new Request('https://worker.example/api/request', {
    method: 'POST',
    headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' },
    body: '{}'
  }), { SITE_ORIGIN: siteOrigin }, {});
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
});

test('CV request fails closed when private services are not configured', async () => {
  const response = await worker.fetch(new Request('https://worker.example/api/request', {
    method: 'POST',
    headers: { Origin: siteOrigin, 'Content-Type': 'application/json' },
    body: '{}'
  }), { SITE_ORIGIN: siteOrigin }, {});
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('access-control-allow-origin'), siteOrigin);
});

test('review page uses a nonce-based script policy and warns against trusting user URLs', async () => {
  const response = await worker.fetch(new Request('https://worker.example/admin/review'), {}, {});
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /script-src 'nonce-/);
  assert.match(html, /Email verification confirms mailbox access only/);
  assert.match(html, /User-provided links are shown as text and are not opened automatically/);
});

test('CV download tokens are private, one-time, and served as attachments', async () => {
  const secret = 'test-secret-with-more-than-thirty-two-characters';
  const token = 'one-time-test-token';
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(token));
  const tokenHash = [...new Uint8Array(signature)].map((part) => part.toString(16).padStart(2, '0')).join('');
  let consumed = false;
  const env = {
    SITE_ORIGIN: siteOrigin,
    SITE_URL: `${siteOrigin}/portfolio-site`,
    WORKER_URL: 'https://worker.example',
    OWNER_EMAIL: 'owner@example.test',
    EMAIL_FROM: 'Portfolio <cv@example.test>',
    RESEND_API_KEY: 'test-key',
    TOKEN_SECRET: secret,
    DB: {
      prepare(sql) {
        return {
          bind(...values) {
            return {
              async first() {
                if (!sql.includes('SELECT t.id AS token_id, r.status')) return null;
                const [submittedHash, now] = values;
                return submittedHash === tokenHash && !consumed && now < Date.now() + 10_000
                  ? { token_id: 'download-token-id', status: 'approved' }
                  : null;
              },
              async run() {
                if (sql.includes('UPDATE access_tokens SET consumed_at')) {
                  if (consumed) return { meta: { changes: 0 } };
                  consumed = true;
                  return { meta: { changes: 1 } };
                }
                return { meta: { changes: 0 } };
              }
            };
          }
        };
      }
    },
    CV_BUCKET: {
      async get(keyName) {
        assert.equal(keyName, 'resume/Tarun_Karmakar_CV.pdf');
        return { body: new Blob(['private cv bytes']).stream() };
      }
    }
  };
  const createRequest = () => new Request('https://worker.example/api/download', {
    method: 'POST',
    headers: { Origin: siteOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token })
  });

  const response = await worker.fetch(createRequest(), env, {});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.match(response.headers.get('content-disposition'), /attachment; filename=/);
  assert.equal(await response.text(), 'private cv bytes');

  const replay = await worker.fetch(createRequest(), env, {});
  assert.equal(replay.status, 404);
});
