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
  addEventListener('pointerdown', e => { if (!nav.contains(e.target)) setMenu(false); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); burger.focus(); } });

  // The mascot: the page paints with a still picture of the face, and the 3D one takes its place when it is ready
  const mascot = $('#mascot');
  const flat = () => { mascot.className = 'mascot flat'; Object.assign($('img', mascot), { src: 'assets/mascot/hero.webp', width: 1016, height: 1200, alt: 'The BeatDock mascot, a violet robot with teal headphones, waving' }); };
  const wake = () => import('./mascot.js')
    .then(m => m.mountMascot($('canvas', mascot), flat))
    .then(face => { if (face) mascot.classList.add('live'); else flat(); }, flat);
  if (document.readyState === 'complete') wake(); else addEventListener('load', wake);

  // Copy the prompt, the setup commands or the MCP configuration, with a small burst on success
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
    const lbl = $('.lbl', b), orig = lbl.textContent, source = b.dataset.copy;
    b.addEventListener('click', async () => {
      const ok = await copy(source ? $(source).textContent : CMD);
      if (ok) burst(b);
      else if (source) $(source).hidden = false; // the text to select by hand
      lbl.textContent = ok ? 'Copied' : 'Select the text to copy';
      announce(ok ? 'Copied to the clipboard' : 'Could not copy. Select the text to copy it.');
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
  const KEEP = 'main .wrap > *, main .rows, footer .wrap > *, .nav-in';
  const hit = (a, b) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
  function scatter() {
    const box = $('.scatter'), vw = document.documentElement.clientWidth;
    box.textContent = '';
    if (vw < 760) return;
    const r = rng(seed), y0 = $('.hero').getBoundingClientRect().bottom + scrollY, y1 = $('footer').getBoundingClientRect().top + scrollY;
    box.style.height = document.documentElement.scrollHeight + 'px';
    const keep = $$(KEEP).map(el => { const b = el.getBoundingClientRect(); return { l: b.left - 28, r: b.right + 28, t: b.top + scrollY - 64, b: b.bottom + scrollY + 28 }; }); // extra room on top: unrevealed blocks still sit 32px low
    $$('.sec[id]').forEach(el => { const t = el.getBoundingClientRect().top + scrollY; keep.push({ l: 0, r: vw, t, b: t + 112 }); }); // what the menu covers after a jump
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
    const [, since, text] = /^(?:: (new in [\d.]+))?\. (.*)/.exec($('.sr', btn).textContent);
    pv.desc.textContent = text;
    pv.badge.textContent = since;
    pv.badge.hidden = !since;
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
  const tour = ['/play', '/radio', '/filter', '/247', '/status'].map(n => cmds.find(b => b.firstChild.textContent === n));
  if (motion) new IntersectionObserver(([e], ob) => {
    if (!e.isIntersecting || touched) return;
    ob.disconnect(); let t = 0; show(tour[0]);
    demo = setInterval(() => { if (++t >= tour.length) return clearInterval(demo); show(tour[t]); }, 2600);
  }, { threshold: .5 }).observe($('.cmd-pv'));

  if (!motion) return;

  // Reveal on scroll (content is visible without JS or with reduced motion)
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px' });
  $$('.rv, [data-wall]').forEach(el => io.observe(el));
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
    const cardTops = cards.map(c => c.getBoundingClientRect().top);
    const groupMid = new Map(groups.map(g => { const r = g.getBoundingClientRect(); return [g, r.top + r.height / 2 - vh / 2]; }));
    // writes
    rows.forEach((r, k) => { r.style.transform = `translate3d(${(rowTops[k] - vh) * r.dataset.speed}px,0,0)`; });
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
