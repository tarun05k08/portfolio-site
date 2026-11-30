/* Tarun Karmakar — portfolio interactions
   1. scroll progress   2. reveal on scroll   3. active nav link
   4. programme filters 5. view-as-table toggles 6. career timeline layout */
const $ = (s, c = document) => c.querySelector(s);
const $$ = (s, c = document) => [...c.querySelectorAll(s)];
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---- 1. scroll progress ---- */
const prog = $('#prog');
const onScroll = () => {
  const el = document.documentElement;
  const max = el.scrollHeight - el.clientHeight;
  prog.style.transform = `scaleX(${max > 0 ? el.scrollTop / max : 0})`;
};
addEventListener('scroll', onScroll, { passive: true });
addEventListener('resize', onScroll);
onScroll();

/* ---- 2. reveal on scroll ---- */
const revealIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) { e.target.classList.add('in'); revealIO.unobserve(e.target); }
  }
}, { threshold: 0.12, rootMargin: '0px 0px -36px 0px' });
$$('.reveal').forEach((el) => revealIO.observe(el));

/* ---- 3. active nav link ---- */
const navLinks = $$('.nav a.nlink');
const linkFor = (id) => navLinks.find((a) => a.getAttribute('href') === `#${id}`);
const navIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    navLinks.forEach((a) => a.classList.remove('active'));
    linkFor(e.target.id)?.classList.add('active');
  }
}, { rootMargin: '-40% 0px -55% 0px' });
['impact', 'programmes', 'cases', 'decisions', 'career', 'contact'].forEach((id) => {
  const sec = document.getElementById(id);
  if (sec) navIO.observe(sec);
});

/* ---- 4. programme filters ---- */
const fbtns = $$('.fbtn');
const cards = $$('.pcard');
const fcount = $('#fcount');
const applyFilter = (f) => {
  let shown = 0;
  cards.forEach((c) => {
    const on = f === 'all' || c.dataset.theme === f;
    c.classList.toggle('off', !on);
    if (on) shown++;
  });
  fcount.textContent = `Showing ${shown} of ${cards.length}`;
};
fbtns.forEach((b) => b.addEventListener('click', () => {
  fbtns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  applyFilter(b.dataset.filter);
}));

/* ---- 5. view-as-table toggles ---- */
$$('.tgl').forEach((btn) => {
  const target = document.getElementById(btn.getAttribute('aria-controls'));
  if (!target) return;
  btn.addEventListener('click', () => {
    const open = target.hidden;
    target.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = open ? 'Hide table' : 'View as table';
  });
});

/* ---- 6. career timeline: position bars + today line ---- */
const TL_START = 2007, TL_SPAN = 20; /* 2007 -> 2027 */
const pct = (year) => Math.max(0, Math.min(100, ((year - TL_START) / TL_SPAN) * 100));
$$('.tl-bar').forEach((bar) => {
  const s = parseFloat(bar.dataset.s), e = parseFloat(bar.dataset.e);
  bar.style.left = pct(s) + '%';
  bar.style.width = Math.max(1.2, pct(e) - pct(s)) + '%';
});
const today = $('#tl-today');
if (today) {
  const now = new Date();
  const fy = now.getFullYear() + (now.getMonth() + 0.5) / 12;
  const firstRow = $('.tl-row');
  const labelPx = firstRow ? parseFloat(getComputedStyle(firstRow).gridTemplateColumns) : 170;
  const off = labelPx + 18; /* label column + gap */
  today.style.left = `calc(${off}px + (100% - ${off}px) * ${pct(fy) / 100})`;
}
