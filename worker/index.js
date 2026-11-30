const EMAIL_CODE_TTL = 10 * 60 * 1000;
const APPROVAL_TTL = 24 * 60 * 60 * 1000;
const DOWNLOAD_TTL = 7 * 24 * 60 * 60 * 1000;
const REQUEST_RETENTION = 30 * 24 * 60 * 60 * 1000;
const CV_OBJECT_KEY = 'resume/Tarun_Karmakar_CV.pdf';

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers }
  });

const noStore = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

function cors(origin) {
  return {
    ...noStore,
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin'
  };
}

function randomHex(bytes = 32) {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return [...value].map((part) => part.toString(16).padStart(2, '0')).join('');
}

function randomCode() {
  return crypto.getRandomValues(new Uint32Array(1))[0].toString().slice(-6).padStart(6, '0');
}

async function hashToken(secret, token) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(token));
  return [...new Uint8Array(signature)].map((part) => part.toString(16).padStart(2, '0')).join('');
}

async function readJson(request) {
  const declaredLength = Number(request.headers.get('Content-Length') || 0);
  if (declaredLength > 12_000 || !request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 12_000) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function validHttpsUrl(value, host) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (!host || url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

function servicesReady(env, includeBucket = false) {
  return Boolean(
    env.DB &&
    env.RESEND_API_KEY &&
    env.TOKEN_SECRET &&
    env.TOKEN_SECRET.length >= 32 &&
    env.EMAIL_FROM &&
    !env.EMAIL_FROM.includes('YOUR_VERIFIED_DOMAIN') &&
    env.OWNER_EMAIL &&
    env.WORKER_URL &&
    !env.WORKER_URL.includes('YOUR_SUBDOMAIN') &&
    (!includeBucket || env.CV_BUCKET)
  );
}

async function sendEmail(env, to, subject, body) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text: body })
  });
  if (!response.ok) throw new Error('Email provider rejected the message');
}

async function apiRequest(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin || origin !== env.SITE_ORIGIN) return json({ message: 'Request origin was not accepted.' }, 403, noStore);
  const headers = cors(origin);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return json({ message: 'Method not allowed.' }, 405, headers);
  const path = new URL(request.url).pathname;
  if (!servicesReady(env, path === '/api/download')) {
    return json({ message: 'The secure CV service is not configured yet.' }, 503, headers);
  }

  if (path === '/api/request') return requestAccess(request, env, headers);
  if (path === '/api/verify') return verifyEmail(request, env, headers);
  if (path === '/api/download') return downloadCv(request, env, headers);
  return json({ message: 'Not found.' }, 404, headers);
}

async function requestAccess(request, env, headers) {
  const data = await readJson(request);
  if (!data || data.consent !== true) return json({ message: 'Complete the required fields and consent.' }, 400, headers);

  const name = text(data.name, 120);
  const email = text(data.email, 254).toLowerCase();
  const company = text(data.company, 160);
  const linkedin = text(data.linkedin, 500);
  const jobUrl = text(data.jobUrl, 1000);
  if (
    !name ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !company ||
    !validHttpsUrl(linkedin, 'linkedin.com') ||
    !validHttpsUrl(jobUrl)
  ) {
    return json({ message: 'Check the required details and use secure HTTPS profile and job links.' }, 400, headers);
  }

  const now = Date.now();
  const clientIp = request.headers.get('CF-Connecting-IP');
  if (!clientIp) return json({ message: 'Request could not be accepted.' }, 400, headers);
  const windowStart = Math.floor(now / (60 * 60 * 1000)) * (60 * 60 * 1000);
  const ipHash = await hashToken(env.TOKEN_SECRET, `request-ip:${clientIp}`);
  const ipLimit = await env.DB.prepare(
    `INSERT INTO request_limits (subject_hash, window_start, request_count)
     VALUES (?, ?, 1)
     ON CONFLICT(subject_hash) DO UPDATE SET
       request_count = CASE WHEN request_limits.window_start = excluded.window_start
         THEN request_limits.request_count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING request_count`
  ).bind(ipHash, windowStart).first();
  if (ipLimit.request_count > 5) return json({ message: 'Request limit reached. Please try again later.' }, 429, headers);
  const dayStart = Math.floor(now / (24 * 60 * 60 * 1000)) * (24 * 60 * 60 * 1000);
  const emailHash = await hashToken(env.TOKEN_SECRET, `request-email:${email}`);
  const emailLimit = await env.DB.prepare(
    `INSERT INTO request_limits (subject_hash, window_start, request_count)
     VALUES (?, ?, 1)
     ON CONFLICT(subject_hash) DO UPDATE SET
       request_count = CASE WHEN request_limits.window_start = excluded.window_start
         THEN request_limits.request_count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING request_count`
  ).bind(emailHash, dayStart).first();
  if (emailLimit.request_count > 3) return json({ message: 'Request limit reached. Please try again tomorrow.' }, 429, headers);

  const id = crypto.randomUUID();
  const code = randomCode();
  const tokenHash = await hashToken(env.TOKEN_SECRET, code);
  await env.DB.prepare(
    `INSERT INTO access_requests
      (id, full_name, work_email, company, linkedin_url, job_url, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'email_pending', ?)`
  ).bind(id, name, email, company, linkedin, jobUrl, now).run();
  await env.DB.prepare(
    `INSERT INTO access_tokens (id, request_id, kind, token_hash, expires_at, created_at)
     VALUES (?, ?, 'email_code', ?, ?, ?)`
  ).bind(crypto.randomUUID(), id, tokenHash, now + EMAIL_CODE_TTL, now).run();

  try {
    await sendEmail(env, email, 'Confirm your CV access request', `Your verification code is ${code}. It expires in 10 minutes. If you did not request the CV, ignore this email.`);
  } catch {
    await env.DB.prepare('DELETE FROM access_requests WHERE id = ?').bind(id).run();
    return json({ message: 'Email could not be sent. Please try again later.' }, 503, headers);
  }
  return json({ requestId: id }, 202, headers);
}

async function verifyEmail(request, env, headers) {
  const data = await readJson(request);
  const requestId = text(data?.requestId, 80);
  const code = text(data?.code, 6);
  if (!requestId || !/^\d{6}$/.test(code)) return json({ message: 'Enter the six-digit code from your email.' }, 400, headers);

  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT t.id AS token_id, t.token_hash, t.expires_at, t.attempts, t.consumed_at,
            r.full_name, r.work_email, r.company, r.linkedin_url, r.job_url, r.status
     FROM access_tokens t JOIN access_requests r ON r.id = t.request_id
     WHERE t.request_id = ? AND t.kind = 'email_code'
     ORDER BY t.created_at DESC LIMIT 1`
  ).bind(requestId).first();
  if (!row || row.status !== 'email_pending' || row.consumed_at || row.expires_at <= now || row.attempts >= 5) {
    return json({ message: 'That code is invalid or expired. Start a new request.' }, 400, headers);
  }

  const submittedHash = await hashToken(env.TOKEN_SECRET, code);
  if (submittedHash !== row.token_hash) {
    const attempt = await env.DB.prepare(
      'UPDATE access_tokens SET attempts = attempts + 1 WHERE id = ? AND attempts < 5 AND consumed_at IS NULL'
    ).bind(row.token_id).run();
    if (attempt.meta.changes !== 1) return json({ message: 'That code is invalid or expired. Start a new request.' }, 409, headers);
    return json({ message: 'That code did not match. Check it and try again.' }, 400, headers);
  }

  const adminToken = randomHex();
  const adminHash = await hashToken(env.TOKEN_SECRET, adminToken);
  const claimed = await env.DB.prepare(
    `UPDATE access_tokens SET consumed_at = ?
     WHERE id = ? AND consumed_at IS NULL AND expires_at > ? AND attempts < 5`
  ).bind(now, row.token_id, now).run();
  if (claimed.meta.changes !== 1) return json({ message: 'That code is invalid or expired. Start a new request.' }, 409, headers);
  await env.DB.prepare(
    `INSERT INTO access_tokens (id, request_id, kind, token_hash, expires_at, created_at)
     VALUES (?, ?, 'approval', ?, ?, ?)`
  ).bind(crypto.randomUUID(), requestId, adminHash, now + APPROVAL_TTL, now).run();
  await env.DB.prepare(
    "UPDATE access_requests SET status = 'review_pending', verified_at = ? WHERE id = ?"
  ).bind(now, requestId).run();

  const reviewUrl = `${env.WORKER_URL}/admin/review#token=${encodeURIComponent(adminToken)}`;
  const ownerMessage = [
    'A recruiter CV request has verified access to its email mailbox.',
    '',
    'Email verification does not establish recruiter identity. Review the request details independently before approving.',
    `Review request (expires in 24 hours): ${reviewUrl}`
  ].join('\n');

  try {
    await sendEmail(env, env.OWNER_EMAIL, 'Recruiter CV request — review required', ownerMessage);
  } catch {
    await env.DB.prepare("UPDATE access_requests SET status = 'email_pending', verified_at = NULL WHERE id = ?").bind(requestId).run();
    await env.DB.prepare('DELETE FROM access_tokens WHERE request_id = ? AND kind = ?').bind(requestId, 'approval').run();
    await env.DB.prepare('UPDATE access_tokens SET consumed_at = NULL WHERE id = ?').bind(row.token_id).run();
    return json({ message: 'Your email was verified, but the request could not be sent for review. Please try again.' }, 503, headers);
  }
  return json({ accepted: true }, 200, headers);
}

async function downloadCv(request, env, headers) {
  const data = await readJson(request);
  const token = text(data?.token, 128);
  if (!token) return json({ message: 'Download link is invalid or expired.' }, 400, headers);
  const tokenHash = await hashToken(env.TOKEN_SECRET, token);
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT t.id AS token_id, r.status
     FROM access_tokens t JOIN access_requests r ON r.id = t.request_id
     WHERE t.token_hash = ? AND t.kind = 'cv_download'
       AND t.consumed_at IS NULL AND t.expires_at > ?`
  ).bind(tokenHash, now).first();
  if (!row || row.status !== 'approved') return json({ message: 'Download link is invalid or expired.' }, 404, headers);

  const object = await env.CV_BUCKET.get(CV_OBJECT_KEY);
  if (!object) return json({ message: 'The CV file is temporarily unavailable.' }, 503, headers);
  const consumed = await env.DB.prepare(
    `UPDATE access_tokens SET consumed_at = ?
     WHERE id = ? AND kind = 'cv_download' AND consumed_at IS NULL AND expires_at > ?`
  ).bind(now, row.token_id, now).run();
  if (consumed.meta.changes !== 1) return json({ message: 'Download link has already been used.' }, 410, headers);

  const downloadHeaders = new Headers(headers);
  downloadHeaders.set('Content-Type', 'application/pdf');
  downloadHeaders.set('Content-Disposition', 'attachment; filename="Tarun_Karmakar_CV.pdf"');
  return new Response(object.body, { headers: downloadHeaders });
}

async function adminRequest(request, env, path) {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin) return json({ message: 'Request origin was not accepted.' }, 403, noStore);
  if (request.method !== 'POST') return json({ message: 'Method not allowed.' }, 405, noStore);
  if (!servicesReady(env)) return json({ message: 'The secure CV service is not configured yet.' }, 503, noStore);

  const data = await readJson(request);
  const token = text(data?.token, 128);
  if (!token) return json({ message: 'Review link is invalid or expired.' }, 400, noStore);
  const tokenHash = await hashToken(env.TOKEN_SECRET, token);
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT t.id AS token_id, t.request_id, r.full_name, r.work_email, r.company,
            r.linkedin_url, r.job_url, r.status
     FROM access_tokens t JOIN access_requests r ON r.id = t.request_id
     WHERE t.token_hash = ? AND t.kind = 'approval'
       AND t.consumed_at IS NULL AND t.expires_at > ?`
  ).bind(tokenHash, now).first();
  if (!row || row.status !== 'review_pending') return json({ message: 'Review link is invalid or expired.' }, 404, noStore);

  if (path === '/api/admin/details') {
    return json({
      name: row.full_name,
      email: row.work_email,
      company: row.company,
      linkedin: row.linkedin_url,
      jobUrl: row.job_url
    }, 200, noStore);
  }

  const action = data.action;
  if (path !== '/api/admin/decision' || !['approve', 'reject'].includes(action)) {
    return json({ message: 'Choose approve or reject.' }, 400, noStore);
  }
  const claim = await env.DB.prepare(
    `UPDATE access_tokens SET consumed_at = ?
     WHERE id = ? AND kind = 'approval' AND consumed_at IS NULL AND expires_at > ?`
  ).bind(now, row.token_id, now).run();
  if (claim.meta.changes !== 1) return json({ message: 'This review link has already been used.' }, 409, noStore);

  if (action === 'reject') {
    await env.DB.prepare("UPDATE access_requests SET status = 'rejected' WHERE id = ?").bind(row.request_id).run();
    return json({ accepted: true }, 200, noStore);
  }

  const downloadToken = randomHex();
  const downloadHash = await hashToken(env.TOKEN_SECRET, downloadToken);
  const downloadTokenId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO access_tokens (id, request_id, kind, token_hash, expires_at, created_at)
     VALUES (?, ?, 'cv_download', ?, ?, ?)`
  ).bind(downloadTokenId, row.request_id, downloadHash, now + DOWNLOAD_TTL, now).run();
  await env.DB.prepare("UPDATE access_requests SET status = 'approved' WHERE id = ?").bind(row.request_id).run();

  const downloadUrl = `${env.SITE_URL}/recruiter-verification.html#download=${encodeURIComponent(downloadToken)}`;
  try {
    await sendEmail(
      env,
      row.work_email,
      'Your CV access request was approved',
      `Your request was approved. Download the CV within seven days using this one-time link:\n\n${downloadUrl}\n\nThe link expires after one successful download.`
    );
  } catch {
    await env.DB.prepare("UPDATE access_requests SET status = 'review_pending' WHERE id = ?").bind(row.request_id).run();
    await env.DB.prepare('DELETE FROM access_tokens WHERE id = ?').bind(downloadTokenId).run();
    await env.DB.prepare('UPDATE access_tokens SET consumed_at = NULL WHERE id = ?').bind(row.token_id).run();
    return json({ message: 'Approval was not emailed. You can retry from this review page.' }, 503, noStore);
  }
  return json({ accepted: true }, 200, noStore);
}

function adminReviewPage() {
  const nonce = randomHex(16);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>Review CV request</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:48px auto;padding:0 20px;background:#111827;color:#e5e7eb}h1{font-size:2rem}dl{display:grid;grid-template-columns:150px 1fr;gap:12px}dt{color:#93c5fd}dd{margin:0;overflow-wrap:anywhere}.actions{display:flex;gap:12px;margin-top:24px}button{padding:12px 18px;border:0;border-radius:20px;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}button.reject{background:#374151}#status{min-height:24px;color:#cbd5e1}@media(max-width:520px){dl{grid-template-columns:1fr;gap:4px}dd{margin-bottom:12px}}</style></head>
<body><main><h1>Review CV access request</h1>
<p>Email verification confirms mailbox access only. Independently check the recruiter and role before approving. User-provided links are shown as text and are not opened automatically.</p>
<dl id="details" hidden></dl><p id="status" role="status" aria-live="polite">Checking review link…</p>
<div class="actions" id="actions" hidden><button data-action="approve">Approve and email one-time CV link</button><button class="reject" data-action="reject">Reject</button></div></main>
<script nonce="${nonce}">
const token=new URLSearchParams(location.hash.slice(1)).get('token');
const status=document.querySelector('#status'),details=document.querySelector('#details'),actions=document.querySelector('#actions');
const showDetails=data=>{for(const [label,value] of [['Name',data.name],['Company',data.company],['Work email',data.email],['LinkedIn URL',data.linkedin],['Job/company URL',data.jobUrl]]){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;details.append(dt,dd)}details.hidden=false;actions.hidden=false;status.textContent='Review these details independently before approving.'};
const post=async(path,data)=>{const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const result=await response.json();if(!response.ok)throw new Error(result.message||'Request failed');return result};
if(!token){status.textContent='This review link is invalid or has expired.'}else{post('/api/admin/details',{token}).then(showDetails).catch(error=>{status.textContent=error.message})}
actions.addEventListener('click',async event=>{const action=event.target.dataset.action;if(!action)return;for(const button of actions.querySelectorAll('button'))button.disabled=true;try{await post('/api/admin/decision',{token,action});details.hidden=true;actions.hidden=true;status.textContent=action==='approve'?'Approved. A one-time download link has been emailed.':'Request rejected.';history.replaceState(null,'',location.pathname)}catch(error){status.textContent=error.message;for(const button of actions.querySelectorAll('button'))button.disabled=false}});
</script></body></html>`;
  return new Response(html, {
    headers: {
      ...noStore,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
    }
  });
}

async function fetchHandler(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/health' && request.method === 'GET') return json({ ok: true }, 200, noStore);
  if (url.pathname === '/admin/review' && request.method === 'GET') return adminReviewPage();
  if (url.pathname.startsWith('/api/admin/')) return adminRequest(request, env, url.pathname);
  if (url.pathname.startsWith('/api/')) return apiRequest(request, env);
  return json({ message: 'Not found.' }, 404, noStore);
}

export default {
  fetch: fetchHandler,
  async scheduled(_event, env, ctx) {
    const cutoff = Date.now() - REQUEST_RETENTION;
    const now = Date.now();
    ctx.waitUntil(Promise.all([
      env.DB.prepare('DELETE FROM access_requests WHERE created_at < ?').bind(cutoff).run(),
      env.DB.prepare('DELETE FROM access_tokens WHERE expires_at < ?').bind(now).run(),
      env.DB.prepare('DELETE FROM request_limits WHERE window_start < ?').bind(now - 24 * 60 * 60 * 1000).run()
    ]));
  }
};
