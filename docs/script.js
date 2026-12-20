(() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const motion = document.documentElement.classList.contains('motion');
  const fine = matchMedia('(pointer: fine)').matches;
  const announce = m => { const el = $('#announce'); el.textContent = ''; setTimeout(() => el.textContent = m, 60); };

  // "Add to Discord" exists only when an invite URL is configured
  const invite = document.body.dataset.inviteUrl;
  if (invite) $$('.js-invite').forEach(a => { a.href = invite; a.hidden = false; });

  // Mobile menu
  const nav = $('#nav'), burger = $('#burger'), menu = $('#mnav');
  const setMenu = open => { burger.setAttribute('aria-expanded', open); menu.hidden = !open; };
  burger.addEventListener('click', () => setMenu(menu.hidden));
  menu.addEventListener('click', e => { if (e.target.closest('a')) setMenu(false); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); burger.focus(); } });

  // Copy the deploy command, with a small burst on success
  const CMD = $$('.term .ln').map(l => l.textContent).join('\n');
  const COLORS = ['#9B82FF', '#99FFCC', '#FFD1B8', '#7FC4FF', '#FFECA3'];
  function burst(el) {
    if (!motion) return;
    for (let i = 0; i < 10; i++) {
      const s = document.createElement('i'), a = (Math.PI * 2 * i) / 10, d = 36 + Math.random() * 18;
      s.className = 'spark'; s.style.background = COLORS[i % COLORS.length];
      s.style.setProperty('--dx', Math.cos(a) * d + 'px'); s.style.setProperty('--dy', Math.sin(a) * d + 'px');
      el.append(s); setTimeout(() => s.remove(), 700);
    }
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;opacity:0'; document.body.append(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove(); return ok;
    }
  }
  $$('[data-copy]').forEach(b => {
    const lbl = $('.lbl', b), orig = lbl.textContent;
    b.addEventListener('click', async () => {
      const ok = await copy(CMD);
      if (ok) burst(b);
      const inBox = b.classList.contains('copy');
      lbl.textContent = ok ? (inBox ? 'Copied' : 'Copied. Paste it in a terminal') : (inBox ? 'Select the text to copy' : 'Copy it from the Deploy box');
      announce(ok ? 'Deploy command copied to the clipboard' : 'Could not copy. The command is in the Deploy section.');
      clearTimeout(b._t); b._t = setTimeout(() => lbl.textContent = orig, 2400);
    });
  });

  // One random seed per page load drives icon placement and every float's own timing
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const rng = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const tr = rng(seed ^ 0x9e3779b9);
  $$('.bob').forEach(b => {
    const t = parseFloat(b.style.getPropertyValue('--t')) || 7;
    b.style.setProperty('--t', (t * (.75 + tr() * .6)).toFixed(2) + 's');
    b.style.setProperty('--dl', (-tr() * 12).toFixed(2) + 's');
  });

  const ICONS = 'headphones mic equalizer radio play pause notes pick drum boombox cd metronome shield link clock plug warning gear knob server wand heart star wave'.split(' ');
  const SPIN = new Set(['cd', 'gear', 'star']);
  // Everything an icon must never cover: every content block, the marquee, the mascots, the nav and the footer
  const KEEP = 'main .wrap > *, main .rows, .side, footer .wrap > *, .nav-in';
  const hit = (a, b) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
  function scatter() {
    const box = $('.scatter'), vw = document.documentElement.clientWidth;
    box.textContent = '';
    if (vw < 760) return;
    const r = rng(seed), y0 = $('.hero').getBoundingClientRect().bottom + scrollY, y1 = $('footer').getBoundingClientRect().top + scrollY;
    box.style.height = document.documentElement.scrollHeight + 'px';
    const keep = $$(KEEP).map(el => { const b = el.getBoundingClientRect(); return { l: b.left - 28, r: b.right + 28, t: b.top + scrollY - 64, b: b.bottom + scrollY + 28 }; }); // extra room on top: unrevealed blocks still sit 32px low
    const want = Math.min(42, Math.round((y1 - y0) / (vw >= 1500 ? 230 : vw >= 1100 ? 380 : 650)));
    const bag = [...ICONS].sort(() => r() - .5), placed = [];
    for (let tries = 0; placed.length < want && tries < want * 120; tries++) {
      const size = 44 + r() * (vw >= 1500 ? 72 : 44), x = 6 + r() * (vw - size - 12), y = y0 + r() * (y1 - y0 - size);
      const c = { l: x, r: x + size, t: y, b: y + size };
      if (keep.some(k => hit(c, k)) || placed.some(p => Math.hypot(p.x - x, p.y - y) < (p.size + size) * .75)) continue;
      placed.push({ x, y, size });
    }
    placed.forEach((p, i) => {
      const name = bag[i % bag.length], img = new Image();
      Object.assign(img, { src: `assets/icons/${name}.webp`, alt: '', loading: 'lazy', decoding: 'async', width: 224, height: 224 });
      img.className = SPIN.has(name) ? 'bob spin' : 'bob';
      img.style.cssText = `left:${p.x.toFixed(0)}px;top:${p.y.toFixed(0)}px;width:${p.size.toFixed(0)}px;--t:${(4.5 + r() * 5).toFixed(2)}s;--dl:${(-r() * 10).toFixed(2)}s;--dx:${(6 + r() * 18).toFixed(0)}px;--r0:${(-8 - r() * 16).toFixed(0)}deg;--r1:${(6 + r() * 18).toFixed(0)}deg;--s:${(14 + r() * 16).toFixed(0)}s`;
      box.append(img);
    });
  }
  if (document.readyState === 'complete') scatter(); else addEventListener('load', scatter);
  let rz = 0; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(scatter, 250); });

  // Hero headline split into words that rise in; the h1 keeps one clean accessible name
  const h1 = $('[data-split]');
  h1.setAttribute('aria-label', h1.textContent.replace(/\s+/g, ' ').trim());
  let wi = 0;
  [...h1.childNodes].forEach(n => {
    if (n.nodeType === 3) {
      const frag = document.createDocumentFragment();
      n.textContent.split(/(\s+)/).forEach(t => {
        if (!t.trim()) return frag.append(t);
        const s = Object.assign(document.createElement('span'), { className: 'w', textContent: t });
        s.setAttribute('aria-hidden', 'true'); s.style.setProperty('--d', (wi++ * 70) + 'ms'); frag.append(s);
      });
      n.replaceWith(frag);
    } else { n.classList.add('w'); n.style.setProperty('--d', (wi++ * 70) + 'ms'); }
  });

  // Commands: the preview mirrors the command you point at, tap or focus (descriptions live in each button for screen readers)
  const pv = { cat: $('.cp-cat'), name: $('.cp-name'), args: $('.cp-args'), desc: $('.cp-desc'), badge: $('.cp-new') };
  const cmds = $$('.cmd');
  let typing = 0, demo = 0, touched = false;
  function show(btn) {
    cmds.forEach(b => b.setAttribute('aria-pressed', b === btn));
    const name = btn.firstChild.textContent, args = btn.dataset.args;
    pv.cat.textContent = btn.closest('.grp').querySelector('h3').textContent;
    pv.desc.textContent = $('.sr', btn).textContent.replace(/^(: new in 3\.0)?\. /, '');
    pv.badge.hidden = !btn.classList.contains('new');
    pv.args.textContent = args ? ' ' + args : '';
    clearInterval(typing);
    if (!motion) { pv.name.textContent = name; return; }
    pv.desc.classList.remove('swap'); pv.desc.offsetWidth; pv.desc.classList.add('swap');
    let k = 1; pv.name.textContent = '/';
    typing = setInterval(() => { pv.name.textContent = name.slice(0, ++k); if (k >= name.length) clearInterval(typing); }, 45);
  }
  const pick = btn => { touched = true; clearInterval(demo); show(btn); };
  cmds.forEach(b => {
    b.addEventListener('click', () => pick(b));
    b.addEventListener('focus', () => pick(b));
    if (fine) b.addEventListener('pointerenter', () => pick(b));
  });
  // A short typed demo of a few commands when the section first scrolls in, until someone interacts
  const tour = ['/play', '/filter', '/247', '/status', '/history'].map(n => cmds.find(b => b.firstChild.textContent === n));
  if (motion) new IntersectionObserver(([e], ob) => {
    if (!e.isIntersecting || touched) return;
    ob.disconnect(); let t = 0; show(tour[0]);
    demo = setInterval(() => { if (++t >= tour.length) return clearInterval(demo); show(tour[t]); }, 2600);
  }, { threshold: .5 }).observe($('.cmd-pv'));

  if (!motion) return;

  // Statement whose words light up as it scrolls through the viewport
  const lit = $('[data-lit]');
  const wrapWords = el => [...el.childNodes].forEach(n => {
    if (n.nodeType === 3) {
      const frag = document.createDocumentFragment();
      n.textContent.split(/(\s+)/).forEach(t => t.trim() ? frag.append(Object.assign(document.createElement('span'), { className: 'lw', textContent: t })) : frag.append(t));
      n.replaceWith(frag);
    } else wrapWords(n);
  });
  wrapWords(lit);
  const litWords = $$('.lw', lit);

  // Count-up: one whole number at a time, eased, always ending on the exact value; the real value stays for screen readers
  const counters = $$('[data-odo]').map(el => {
    const n = +el.textContent.trim();
    el.innerHTML = `<span class="sr">${n}</span><span class="cnt" aria-hidden="true">${n}</span>`;
    return { el, n, out: $('.cnt', el), raf: 0 };
  });
  function count(c, ms = 1400) {
    cancelAnimationFrame(c.raf);
    if (document.hidden || c.n === 0) { c.out.textContent = c.n; return; }
    const t0 = performance.now();
    const tick = now => {
      const p = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - p, 3);
      c.out.textContent = p < 1 ? Math.floor(e * c.n) : c.n;
      if (p < 1) c.raf = requestAnimationFrame(tick);
    };
    c.out.textContent = 0; c.raf = requestAnimationFrame(tick);
  }
  const cio = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return;
    const c = counters.find(x => x.el === e.target); cio.unobserve(e.target); count(c);
  }), { threshold: .6 });
  counters.forEach(c => {
    cio.observe(c.el);
    if (fine) c.el.closest('.num').addEventListener('pointerenter', () => count(c, 900));
  });

  // Reveal on scroll (content is visible without JS or with reduced motion)
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px' });
  $$('.rv, .num, [data-wall]').forEach(el => io.observe(el));
  $$('[data-wall]').forEach(ul => $$('li', ul).forEach((li, i) => li.style.setProperty('--d', 200 + i * 60 + 'ms')));

  // Background tone shifts between sections
  const tones = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) document.body.style.setProperty('--bg', e.target.dataset.tone); }), { rootMargin: '-45% 0px -45% 0px' });
  $$('[data-tone]').forEach(s => tones.observe(s));

  // Rotating filter names: only while visible, two rounds, then it rests
  const rot = $('#rot');
  let i = 0, rounds = 0, timer = 0;
  const step = () => {
    i++; rot.style.transform = `translateY(${-i * 1.1}em)`;
    if (i === rot.children.length - 1) setTimeout(() => {
      rot.style.transition = 'none'; i = 0; rot.style.transform = ''; rot.offsetHeight; rot.style.transition = '';
      if (++rounds >= 2) clearInterval(timer);
    }, 750);
  };
  new IntersectionObserver(([e]) => { clearInterval(timer); if (e.isIntersecting && rounds < 2) timer = setInterval(step, 1700); }).observe(rot);

  // One rAF pass for everything tied to scroll or pointer
  const rows = $$('.row'), cards = $$('.card'), floats = $$('[data-depth]');
  const groups = [...new Set(floats.map(f => f.parentElement))];
  let ticking = false;
  function frame() {
    ticking = false;
    const vh = innerHeight;
    // reads
    const rowTops = rows.map(r => r.getBoundingClientRect().top);
    const lr = lit.getBoundingClientRect();
    const cardTops = cards.map(c => c.getBoundingClientRect().top);
    const groupMid = new Map(groups.map(g => { const r = g.getBoundingClientRect(); return [g, r.top + r.height / 2 - vh / 2]; }));
    // writes
    rows.forEach((r, k) => { r.style.transform = `translate3d(${(rowTops[k] - vh) * r.dataset.speed}px,0,0)`; });
    const p = Math.min(1, Math.max(0, (vh * .85 - lr.top) / (lr.height + vh * .35)));
    const on = Math.round(p * litWords.length); litWords.forEach((w, k) => w.classList.toggle('on', k < on));
    if (innerWidth > 900) cards.forEach((c, k) => {
      if (k === cards.length - 1) return;
      const d = Math.max(0, Math.min(1, 1 - (cardTops[k + 1] - 160) / 500));
      c.style.transform = `scale(${1 - d * .05})`;
    });
    floats.forEach(f => {
      f.style.translate = `0 ${-groupMid.get(f.parentElement) * f.dataset.depth * .0025}px`;
    });
  }
  const req = () => { if (!ticking) { ticking = true; requestAnimationFrame(frame); } };
  addEventListener('scroll', () => { nav.classList.toggle('scrolled', scrollY > 8); req(); }, { passive: true });
  addEventListener('resize', req);
  req();
})();
