const status = document.querySelector('#form-status');
const requestForm = document.querySelector('#request-form');
const codeForm = document.querySelector('#code-form');
const apiBase = document.querySelector('meta[name="gate-api-url"]')?.content.trim();
let requestId = '';

if (!apiBase) {
  status.textContent = 'Secure CV requests are not configured yet. Please contact me by email; do not send identity or financial documents.';
} else {
  requestForm.hidden = false;
  status.textContent = 'Your details are used only for this request and deleted within 30 days.';
}

const downloadToken = new URLSearchParams(location.hash.slice(1)).get('download');
if (downloadToken && apiBase) {
  requestForm.hidden = true;
  codeForm.hidden = true;
  status.textContent = 'Preparing your one-time CV download…';
  fetch(new URL('/api/download', apiBase), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: downloadToken })
  }).then(async (response) => {
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.message || 'The download link could not be used.');
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Tarun_Karmakar_CV.pdf';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    history.replaceState(null, '', location.pathname);
    status.textContent = 'Your CV download has started.';
  }).catch((error) => {
    status.textContent = error.message || 'The download link could not be used.';
  });
}

const submit = async (path, data, button) => {
  button.disabled = true;
  try {
    const response = await fetch(new URL(path, apiBase), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'The request could not be completed. Please try again later.');
    return result;
  } finally {
    button.disabled = false;
  }
};

requestForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(requestForm);
  const button = requestForm.querySelector('button');
  status.textContent = 'Sending a code to your work email…';
  try {
    const result = await submit('/api/request', {
      name: form.get('name'),
      email: form.get('email'),
      company: form.get('company'),
      linkedin: form.get('linkedin'),
      jobUrl: form.get('jobUrl'),
      consent: form.get('consent') === 'on'
    }, button);
    requestId = result.requestId;
    requestForm.hidden = true;
    codeForm.hidden = false;
    status.textContent = 'If the request was accepted, a verification code has been emailed. Check your inbox and enter it below.';
    codeForm.querySelector('input').focus();
  } catch (error) {
    status.textContent = error.message;
  }
});

codeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = codeForm.querySelector('button');
  const code = new FormData(codeForm).get('code');
  status.textContent = 'Verifying your email…';
  try {
    await submit('/api/verify', { requestId, code }, button);
    codeForm.hidden = true;
    status.textContent = 'Your request is submitted for manual review. Email verification confirms mailbox access only; it does not prove recruiter identity. I’ll contact you if approved.';
  } catch (error) {
    status.textContent = error.message;
  }
});
