document.addEventListener('DOMContentLoaded', () => {
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 1. GSAP + ScrollTrigger Animations
  if (window.gsap && !prefersReducedMotion) {
    const gsap = window.gsap;
    if (window.ScrollTrigger) {
      gsap.registerPlugin(window.ScrollTrigger);
    }

    // Hero entrance timeline
    const heroTl = gsap.timeline({ defaults: { ease: 'power3.out' } });
    heroTl
      .from('.hero-kicker', { y: 18, opacity: 0, duration: 0.55 })
      .from('.hero h1 span', { y: 34, opacity: 0, duration: 0.65, stagger: 0.12 }, '-=0.3')
      .from('.hero-sub', { y: 20, opacity: 0, duration: 0.55 }, '-=0.35')
      .from('.hero-actions', { y: 18, opacity: 0, duration: 0.5 }, '-=0.35')
      .from('.hero-meta', { opacity: 0, duration: 0.45 }, '-=0.3')
      .from('.beetle-img', { scale: 0.93, opacity: 0, duration: 0.9, ease: 'power2.out' }, 0.15)
      .from('.fig-callout', { x: -14, opacity: 0, duration: 0.55 }, 0.55)
      .from('.seen-card', { y: 20, opacity: 0, duration: 0.6 }, 0.65)
      .from('.diff-dock', { y: 28, opacity: 0, duration: 0.7 }, 0.45);

    // Subtle floating idle on the seen-card
    gsap.to('.seen-card', {
      y: -6,
      duration: 2.8,
      repeat: -1,
      yoyo: true,
      ease: 'sine.inOut'
    });

    if (window.ScrollTrigger) {
      // Hero beetle & crosshair scroll parallax
      gsap.to('.beetle-wrap', {
        yPercent: -8,
        ease: 'none',
        scrollTrigger: {
          trigger: '.hero',
          start: 'top top',
          end: 'bottom top',
          scrub: true
        }
      });

      gsap.to('.crosshair', {
        rotation: 90,
        ease: 'none',
        scrollTrigger: {
          trigger: '.hero',
          start: 'top top',
          end: 'bottom top',
          scrub: true
        }
      });

      // Section headers
      gsap.utils.toArray('.section-header').forEach((header) => {
        gsap.from(header, {
          y: 24,
          opacity: 0,
          duration: 0.7,
          ease: 'power3.out',
          scrollTrigger: {
            trigger: header,
            start: 'top 86%',
            once: true
          }
        });
      });

      // Staggered grids on scroll
      const staggerGroups = [
        { trigger: '.timeline-grid', items: '.timeline-node', stagger: 0.08 },
        { trigger: '.bento', items: '.spotlight-card', stagger: 0.1 },
        { trigger: '#setup-hosted', items: '.setup-step', stagger: 0.1 },
        { trigger: '.mcp-tools', items: '.mcp-tool', stagger: 0.07 },
        { trigger: '.privacy-list', items: '.privacy-item', stagger: 0.09 }
      ];

      staggerGroups.forEach(({ trigger, items, stagger }) => {
        const container = document.querySelector(trigger);
        if (!container) return;
        gsap.from(container.querySelectorAll(items), {
          y: 26,
          opacity: 0,
          duration: 0.65,
          stagger,
          ease: 'power3.out',
          scrollTrigger: {
            trigger: container,
            start: 'top 85%',
            once: true
          }
        });
      });

      gsap.from('.memory-detail', {
        y: 22,
        opacity: 0,
        duration: 0.65,
        ease: 'power2.out',
        scrollTrigger: {
          trigger: '.memory-detail',
          start: 'top 88%',
          once: true
        }
      });

      gsap.from('.bottom-cta', {
        scale: 0.97,
        y: 24,
        opacity: 0,
        duration: 0.7,
        ease: 'power3.out',
        scrollTrigger: {
          trigger: '.bottom-cta',
          start: 'top 88%',
          once: true
        }
      });
    }
  }

  // 2. Spotlight Hover Tracking on Bento Cards
  document.querySelectorAll('.spotlight-card').forEach((card) => {
    card.addEventListener('mousemove', (e) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      card.style.setProperty('--my', `${e.clientY - rect.top}px`);
    });
  });

  // 3. Interactive Split Diff Dock ("Apply Fix" + "See it in action")
  const applyFixBtn = document.getElementById('dock-apply-btn');
  const dockLine43 = document.getElementById('dock-line-43');
  const dockCode43 = document.getElementById('dock-code-43');
  const dockStatus = document.getElementById('dock-fix-status');
  let fixApplied = false;

  const toggleDockFix = () => {
    fixApplied = !fixApplied;
    if (fixApplied) {
      dockLine43?.classList.remove('hl-warn');
      dockLine43?.classList.add('hl-fixed');
      if (dockCode43) {
        dockCode43.innerHTML = '<span class="kw">return await</span> <span class="fn">checkRevocation</span>(token)';
      }
      if (applyFixBtn) {
        applyFixBtn.textContent = 'Applied (Undo)';
        applyFixBtn.classList.add('applied');
      }
      if (dockStatus) dockStatus.textContent = 'Applied in working tree • Never commits automatically';
    } else {
      dockLine43?.classList.remove('hl-fixed');
      dockLine43?.classList.add('hl-warn');
      if (dockCode43) {
        dockCode43.innerHTML = '<span class="kw">return</span> <span class="fn">verifyJwt</span>(token)';
      }
      if (applyFixBtn) {
        applyFixBtn.textContent = 'Apply Fix';
        applyFixBtn.classList.remove('applied');
      }
      if (dockStatus) dockStatus.textContent = 'Side-by-side preview • Nothing changes until Apply';
    }

    if (window.gsap && dockLine43 && !prefersReducedMotion) {
      window.gsap.fromTo(dockLine43, { x: -6 }, { x: 0, duration: 0.28, ease: 'power2.out' });
    }
  };

  applyFixBtn?.addEventListener('click', toggleDockFix);

  const focusDiffDock = () => {
    const dock = document.getElementById('diff-dock');
    if (!dock) return;
    dock.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (window.gsap && !prefersReducedMotion) {
      window.gsap.fromTo(
        dock,
        { boxShadow: '0 0 0 1px rgba(245,203,77,0.85), 0 28px 90px rgba(245,203,77,0.28)' },
        { boxShadow: '0 28px 90px rgba(0, 0, 0, 0.75)', duration: 1.1, ease: 'power2.out' }
      );
    }
  };

  document.getElementById('see-in-action-btn')?.addEventListener('click', focusDiffDock);
  document.getElementById('seen-card-btn')?.addEventListener('click', focusDiffDock);

  // 4. CLI Install Command Tabs
  const cliCmds = {
    vscode: 'code --install-extension NagulaVSSAbhijith.dejavu-oncall',
    quickopen: 'ext install NagulaVSSAbhijith.dejavu-oncall',
    cursor: 'cursor --install-extension NagulaVSSAbhijith.dejavu-oncall',
    windsurf: 'windsurf --install-extension NagulaVSSAbhijith.dejavu-oncall'
  };

  const cliText = document.getElementById('cli-cmd-text');
  document.querySelectorAll('.cli-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.cli-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const key = tab.dataset.cli;
      if (cliText && cliCmds[key]) cliText.textContent = cliCmds[key];
    });
  });

  // 5. Copy Buttons
  document.querySelectorAll('[data-copy-target], [data-copy-text]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.getAttribute('data-copy-target');
      const text = targetId
        ? document.getElementById(targetId)?.textContent?.trim()
        : btn.getAttribute('data-copy-text');
      if (!text) return;

      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }

      const prev = btn.textContent;
      btn.textContent = 'Copied';
      btn.classList.add('copied');
      setTimeout(() => {
        btn.textContent = prev;
        btn.classList.remove('copied');
      }, 1500);
    });
  });

  // 6. Interactive Commit Memory Timeline
  const memories = {
    a84f19c: {
      cause: 'verifyJwt() was called as a fallback when Redis cache missed, allowing revoked tokens to refresh sessions.',
      file: 'src/auth/session.ts',
      fixDesc: 'Added explicit checkRevocation(token) before returning session. DejaVu flags any fallback to verifyJwt() without revocation.',
      del: '- return verifyJwt(token)',
      add: '+ return await checkRevocation(token)'
    },
    c31e0b2: {
      cause: 'Route handlers imported db.pool at module load before test setup initialized the connection pool.',
      file: 'src/db/index.ts',
      fixDesc: 'Switched to lazy getDbClient() and initialized pool in test setup. Triggers instant match on "Cannot read pool of undefined".',
      del: '- export const pool = new Pool(config);',
      add: '+ export function getDbClient() { return pool ?? initPool(); }'
    },
    '7f02e11': {
      cause: 'Worker retry loop used fixed 100ms delay, causing thundering-herd 429 rate-limit cascades under load.',
      file: 'src/worker/queue.ts',
      fixDesc: 'Added exponential backoff with full jitter. DejaVu warns on new commits modifying retry loops without jitter.',
      del: '- await sleep(100);',
      add: '+ await sleep(Math.random() * Math.min(8000, 100 * 2 ** attempt));'
    },
    e49b10d: {
      cause: 'Webhook handler parsed raw JSON before verifying Stripe signature header, failing on whitespace differences.',
      file: 'src/billing/webhook.ts',
      fixDesc: 'Read raw Buffer body prior to JSON.parse(). DejaVu shows "2 past bugs fixed in this file" at the top of webhook.ts.',
      del: '- const sig = verify(JSON.stringify(req.body));',
      add: '+ const sig = verify(req.rawBody);'
    }
  };

  const tlCause = document.getElementById('tl-cause');
  const tlFile = document.getElementById('tl-file');
  const tlFixDesc = document.getElementById('tl-fix-desc');
  const tlDel = document.getElementById('tl-del');
  const tlAdd = document.getElementById('tl-add');
  const memDetail = document.querySelector('.memory-detail');

  document.querySelectorAll('.timeline-node').forEach((node) => {
    node.addEventListener('click', () => {
      document.querySelectorAll('.timeline-node').forEach((n) => n.classList.remove('active'));
      node.classList.add('active');
      const data = memories[node.dataset.commit];
      if (!data) return;

      if (tlCause) tlCause.textContent = data.cause;
      if (tlFile) tlFile.textContent = data.file;
      if (tlFixDesc) tlFixDesc.textContent = data.fixDesc;
      if (tlDel) tlDel.textContent = data.del;
      if (tlAdd) tlAdd.textContent = data.add;

      if (window.gsap && memDetail && !prefersReducedMotion) {
        window.gsap.fromTo(memDetail, { opacity: 0.5, y: 6 }, { opacity: 1, y: 0, duration: 0.3, ease: 'power2.out' });
      }
    });
  });

  // 7. Setup Mode Switch
  document.querySelectorAll('.setup-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      document.querySelectorAll('.setup-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.setup-grid').forEach((g) => g.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`setup-${mode}`)?.classList.add('active');
    });
  });

  // 8. Reference Tabs + Search Filter
  const searchInput = document.getElementById('ref-search');
  const filterReference = () => {
    const q = (searchInput?.value || '').trim().toLowerCase();
    document.querySelectorAll('#ref-settings tbody tr').forEach((row) => {
      row.style.display = row.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
    document.querySelectorAll('#ref-commands .cmd-row').forEach((row) => {
      row.style.display = row.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  };
  searchInput?.addEventListener('input', filterReference);

  document.querySelectorAll('.ref-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.ref;
      document.querySelectorAll('.ref-tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.ref-pane').forEach((p) => p.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById(`ref-${target}`)?.classList.add('active');
    });
  });
});
