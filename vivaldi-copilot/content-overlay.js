(() => {
  if (window.__kevinOsCopilotLoaded) return;
  window.__kevinOsCopilotLoaded = true;

  const SOM_LAYER_ID = '__kevin_os_som_layer';
  const RING_LAYER_ID = '__kevin_os_ring_layer';
  const HUD_ID = '__kevin_os_copilot_hud';

  let elementRegistry = new Map();

  function cleanText(raw) {
    return String(raw || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90);
  }

  function isVisibleElement(el, rect, vw, vh) {
    if (!rect || rect.width < 6 || rect.height < 6) return false;
    if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') < 0.05 ||
      style.pointerEvents === 'none'
    ) {
      return false;
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

  function collectInteractiveInDoc(doc, offsetX, offsetY, vw, vh, out) {
    const selector = [
      'a[href]',
      'button',
      'input:not([type="hidden"])',
      'textarea',
      'select',
      '[role="button"]',
      '[role="link"]',
      '[role="tab"]',
      '[role="menuitem"]',
      '[role="option"]',
      '[role="checkbox"]',
      '[role="radio"]',
      'summary',
      'label[for]',
      '[onclick]',
      '[download]',
    ].join(',');

    let nodes = [];
    try {
      nodes = Array.from(doc.querySelectorAll(selector));
    } catch {
      return;
    }

    for (const el of nodes) {
      // Skip our own HUD overlay
      if (el.closest && el.closest(`#${HUD_ID}`)) continue;
      let rect;
      try {
        rect = el.getBoundingClientRect();
      } catch {
        continue;
      }
      const absRect = {
        left: rect.left + offsetX,
        top: rect.top + offsetY,
        right: rect.right + offsetX,
        bottom: rect.bottom + offsetY,
        width: rect.width,
        height: rect.height,
      };
      if (!isVisibleElement(el, absRect, vw, vh)) continue;

      const cx = Math.max(2, Math.min(vw - 2, absRect.left + absRect.width / 2));
      const cy = Math.max(2, Math.min(vh - 2, absRect.top + absRect.height / 2));

      const tag = (el.tagName || '').toLowerCase();
      const text = cleanText(
        el.innerText ||
          el.textContent ||
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          el.getAttribute('alt') ||
          (tag === 'input' ? el.value : '')
      );
      const placeholder = cleanText(el.getAttribute('placeholder') || '');
      const href = tag === 'a' && el.href && !el.href.startsWith('javascript:') ? String(el.href).slice(0, 260) : '';
      const role = cleanText(el.getAttribute('role') || '');
      const type = cleanText(el.getAttribute('type') || '');

      // Skip totally unlabeled tiny icons unless they are inputs or download links
      if (!text && !placeholder && !href && tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
        if (absRect.width < 18 && absRect.height < 18) continue;
      }

      out.push({
        el,
        tag,
        role: role || undefined,
        type: type || undefined,
        text,
        placeholder: placeholder || undefined,
        href: href || undefined,
        x: Math.round(cx),
        y: Math.round(cy),
        left: Math.round(absRect.left),
        top: Math.round(absRect.top),
        w: Math.round(absRect.width),
        h: Math.round(absRect.height),
      });
    }

    // Also inspect accessible same-origin iframes (common in Elentra / Rise 360 modules!)
    try {
      const iframes = Array.from(doc.querySelectorAll('iframe'));
      for (const frame of iframes) {
        try {
          const fRect = frame.getBoundingClientRect();
          if (fRect.width < 40 || fRect.height < 40) continue;
          const fDoc = frame.contentDocument;
          if (!fDoc) continue;
          collectInteractiveInDoc(fDoc, offsetX + fRect.left, offsetY + fRect.top, vw, vh, out);
        } catch {
          // cross-origin iframe — Gemini can still click via normalized coordinates!
        }
      }
    } catch {
      // ignore
    }
  }

  function clearTags() {
    const existing = document.getElementById(SOM_LAYER_ID);
    if (existing) existing.remove();
  }

  function tagElements() {
    clearTags();
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;

    const raw = [];
    collectInteractiveInDoc(document, 0, 0, vw, vh, raw);

    // Sort top-to-bottom, left-to-right and deduplicate near-identical centers
    raw.sort((a, b) => (Math.abs(a.y - b.y) > 12 ? a.y - b.y : a.x - b.x));

    const filtered = [];
    for (const item of raw) {
      const dup = filtered.some((prev) => Math.abs(prev.x - item.x) < 10 && Math.abs(prev.y - item.y) < 10);
      if (dup) continue;
      filtered.push(item);
      if (filtered.length >= 95) break;
    }

    const layer = document.createElement('div');
    layer.id = SOM_LAYER_ID;
    Object.assign(layer.style, {
      position: 'fixed',
      inset: '0',
      width: '100vw',
      height: '100vh',
      pointerEvents: 'none',
      zIndex: '2147483646',
      overflow: 'hidden',
    });

    elementRegistry = new Map();
    const exported = [];

    filtered.forEach((item, idx) => {
      const id = idx + 1;
      elementRegistry.set(id, item);
      exported.push({
        id,
        tag: item.tag,
        role: item.role,
        type: item.type,
        text: item.text,
        placeholder: item.placeholder,
        href: item.href,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
      });

      const badge = document.createElement('div');
      badge.textContent = String(id);
      const bx = Math.max(2, Math.min(vw - 26, item.left));
      const by = Math.max(2, Math.min(vh - 18, item.top));
      Object.assign(badge.style, {
        position: 'fixed',
        left: `${bx}px`,
        top: `${by}px`,
        padding: '1px 4px',
        minWidth: '16px',
        height: '16px',
        lineHeight: '14px',
        textAlign: 'center',
        fontFamily: 'Consolas, Menlo, monospace',
        fontSize: '11px',
        fontWeight: '700',
        color: '#06121A',
        background: '#22D3EE',
        border: '1px solid #083344',
        borderRadius: '4px',
        boxShadow: '0 1px 4px rgba(0,0,0,0.65)',
        pointerEvents: 'none',
      });
      layer.appendChild(badge);
    });

    document.documentElement.appendChild(layer);

    return {
      elements: exported,
      viewport: { width: vw, height: vh },
      url: location.href,
      title: document.title,
    };
  }

  function showClickRing(x, y, label) {
    const old = document.getElementById(RING_LAYER_ID);
    if (old) old.remove();

    const wrap = document.createElement('div');
    wrap.id = RING_LAYER_ID;
    Object.assign(wrap.style, {
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '2147483647',
    });

    const ring = document.createElement('div');
    Object.assign(ring.style, {
      position: 'fixed',
      left: `${Math.round(x - 18)}px`,
      top: `${Math.round(y - 18)}px`,
      width: '36px',
      height: '36px',
      borderRadius: '999px',
      border: '3px solid #22D3EE',
      background: 'rgba(34, 211, 238, 0.22)',
      boxShadow: '0 0 18px rgba(34, 211, 238, 0.9), inset 0 0 10px rgba(99, 102, 241, 0.6)',
      transition: 'transform 220ms ease-out, opacity 300ms ease-out',
      transform: 'scale(0.85)',
    });

    const dot = document.createElement('div');
    Object.assign(dot.style, {
      position: 'fixed',
      left: `${Math.round(x - 4)}px`,
      top: `${Math.round(y - 4)}px`,
      width: '8px',
      height: '8px',
      borderRadius: '999px',
      background: '#FFFFFF',
      boxShadow: '0 0 8px #22D3EE',
    });

    wrap.appendChild(ring);
    wrap.appendChild(dot);

    if (label) {
      const tip = document.createElement('div');
      tip.textContent = String(label).slice(0, 64);
      const tx = Math.max(12, Math.min((window.innerWidth || 1200) - 240, x + 22));
      const ty = Math.max(12, Math.min((window.innerHeight || 800) - 36, y - 14));
      Object.assign(tip.style, {
        position: 'fixed',
        left: `${Math.round(tx)}px`,
        top: `${Math.round(ty)}px`,
        padding: '4px 9px',
        background: 'rgba(10, 11, 18, 0.94)',
        color: '#E0F2FE',
        border: '1px solid rgba(34, 211, 238, 0.7)',
        borderRadius: '7px',
        fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif',
        fontSize: '12px',
        fontWeight: '600',
        boxShadow: '0 6px 18px rgba(0,0,0,0.45)',
        whiteSpace: 'nowrap',
      });
      wrap.appendChild(tip);
    }

    document.documentElement.appendChild(wrap);
    requestAnimationFrame(() => {
      ring.style.transform = 'scale(1.18)';
    });

    setTimeout(() => {
      wrap.style.opacity = '0';
      setTimeout(() => {
        if (wrap.parentNode) wrap.remove();
      }, 320);
    }, 950);
  }

  function setBanner(mode, text) {
    let hud = document.getElementById(HUD_ID);
    if (!hud) {
      hud = document.createElement('div');
      hud.id = HUD_ID;
      Object.assign(hud.style, {
        position: 'fixed',
        right: '16px',
        bottom: '16px',
        zIndex: '2147483647',
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        padding: '8px 12px',
        borderRadius: '999px',
        background: 'rgba(10, 11, 18, 0.94)',
        color: '#F1F5F9',
        border: '1px solid rgba(34, 211, 238, 0.65)',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)',
        fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif',
        fontSize: '12px',
        fontWeight: '600',
        backdropFilter: 'blur(8px)',
        maxWidth: '460px',
      });

      const dot = document.createElement('span');
      dot.id = `${HUD_ID}_dot`;
      Object.assign(dot.style, {
        width: '9px',
        height: '9px',
        borderRadius: '999px',
        background: '#22D3EE',
        flexShrink: '0',
      });

      const msg = document.createElement('span');
      msg.id = `${HUD_ID}_msg`;
      Object.assign(msg.style, {
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      });

      const btn = document.createElement('button');
      btn.id = `${HUD_ID}_btn`;
      btn.type = 'button';
      btn.textContent = '⏸ Pause';
      Object.assign(btn.style, {
        cursor: 'pointer',
        border: '1px solid rgba(255,255,255,0.2)',
        background: 'rgba(255,255,255,0.08)',
        color: '#FFFFFF',
        borderRadius: '999px',
        padding: '3px 9px',
        fontSize: '11px',
        fontWeight: '700',
        flexShrink: '0',
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        try {
          chrome.runtime.sendMessage({ type: 'COPILOT_PAUSE_FROM_PAGE' });
        } catch {
          // ignore
        }
      });

      hud.appendChild(dot);
      hud.appendChild(msg);
      hud.appendChild(btn);
      document.documentElement.appendChild(hud);
    }

    const dotEl = document.getElementById(`${HUD_ID}_dot`);
    const msgEl = document.getElementById(`${HUD_ID}_msg`);
    const btnEl = document.getElementById(`${HUD_ID}_btn`);

    const palette = {
      running: { border: 'rgba(34, 211, 238, 0.75)', dot: '#22D3EE', btnText: '⏸ Pause' },
      paused: { border: 'rgba(245, 158, 11, 0.8)', dot: '#F59E0B', btnText: 'Paused' },
      confirm: { border: 'rgba(245, 158, 11, 0.9)', dot: '#F59E0B', btnText: 'Check Co-Pilot' },
      need_human: { border: 'rgba(244, 63, 94, 0.9)', dot: '#F43F5E', btnText: 'Your Turn' },
    }[mode] || { border: 'rgba(34, 211, 238, 0.75)', dot: '#22D3EE', btnText: '⏸ Pause' };

    hud.style.borderColor = palette.border;
    if (dotEl) dotEl.style.background = palette.dot;
    if (msgEl) msgEl.textContent = String(text || 'Kevin-OS Co-Pilot active');
    if (btnEl) {
      btnEl.textContent = palette.btnText;
      btnEl.style.display = mode === 'running' ? 'inline-block' : 'none';
    }
  }

  function clearBanner() {
    const hud = document.getElementById(HUD_ID);
    if (hud) hud.remove();
  }

  window.__kevinOsCopilot = {
    tagElements,
    clearTags,
    showClickRing,
    setBanner,
    clearBanner,
    getElementRect(id) {
      const entry = elementRegistry.get(Number(id));
      if (!entry) return null;
      return { x: entry.x, y: entry.y, w: entry.w, h: entry.h, text: entry.text, href: entry.href };
    },
  };
})();
