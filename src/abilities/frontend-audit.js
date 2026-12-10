import { resolveOptional, missingMessage } from '../optional-deps.js';

// playwright-core is an optional peer (~14 MB); load it only when an audit runs.
function chromium() {
  const found = resolveOptional('playwright-core');
  if (!found) throw new Error(missingMessage('playwright-core', 'The frontend audit'));
  return found.require('playwright-core').chromium;
}

const defaults = [360, 768, 1280];
const chromeOptions = process.env.EXOSKILL_CHROME_PATH
  ? { executablePath: process.env.EXOSKILL_CHROME_PATH }
  : { channel: 'chrome' };

export const frontendAuditTool = {
  name: 'abilities_frontend_audit',
  description: 'Measure layout overflow, small control boxes, and persistent reduced-motion animations on a local web page. Reports stacked decorative effects as review candidates.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['url'],
    properties: {
      url: { type: 'string', description: 'HTTP(S) URL on localhost, 127.0.0.1 or [::1]' },
      widths: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'integer', minimum: 240, maximum: 1920 } },
    },
  },
};

export async function auditFrontend({ url, widths = defaults }) {
  let target;
  try { target = new URL(url); } catch { throw new Error('a local HTTP(S) URL is required'); }
  if (!['http:', 'https:'].includes(target.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || target.username || target.password) {
    throw new Error('a credential-free local HTTP(S) URL is required');
  }
  if (!Array.isArray(widths) || widths.length < 1 || widths.length > 4 ||
      widths.some((n) => !Number.isInteger(n) || n < 240 || n > 1920)) {
    throw new Error('widths must contain 1 to 4 integer CSS widths between 240 and 1920');
  }
  const browser = await chromium().launch({ ...chromeOptions, chromiumSandbox: true, timeout: 10_000 });
  try {
    const viewports = [];
    for (const width of new Set(widths)) {
      const context = await browser.newContext({
        viewport: { width, height: 850 }, reducedMotion: 'reduce',
        serviceWorkers: 'block', acceptDownloads: false,
      });
      let blockedRequests = 0;
      await context.route('**/*', async (route) => {
        const request = route.request();
        if (new URL(request.url()).origin !== target.origin || !['GET', 'HEAD'].includes(request.method())) {
          blockedRequests++;
          await route.abort();
          return;
        }
        try {
          const response = await route.fetch({ maxRedirects: 0, timeout: 5_000 });
          if (response.status() >= 300 && response.status() < 400 && response.headers().location) {
            blockedRequests++;
            await route.abort();
            return;
          }
          await route.fulfill({ response });
        } catch {
          await route.abort().catch(() => {});
        }
      });
      await context.routeWebSocket('**/*', (socket) => socket.close());
      try {
        const page = await context.newPage();
        const response = await page.goto(target.href, { waitUntil: 'load', timeout: 8_000 });
        if (!response?.ok()) throw new Error(`local page returned HTTP ${response?.status() ?? 'unknown'}`);
        const result = await page.evaluate(measurePage);
        viewports.push({ ...result, blockedRequests });
      } finally {
        await context.close();
      }
    }
    return { engine: 'Chromium', reducedMotion: 'reduce', viewports };
  } finally {
    await browser.close();
  }
}

function measurePage() {
  const rounded = (n) => Math.round(n * 10) / 10;
  const selector = (node) => {
    if (node.id) return '#' + CSS.escape(node.id);
    const parts = [];
    while (node !== document.body && node.parentElement && parts.length < 10) {
      const siblings = [...node.parentElement.children].filter((item) => item.localName === node.localName);
      parts.unshift(`${CSS.escape(node.localName)}:nth-of-type(${siblings.indexOf(node) + 1})`);
      node = node.parentElement;
      if (node.id) return '#' + CSS.escape(node.id) + ' > ' + parts.join(' > ');
    }
    return (node === document.body ? 'body > ' : '') + parts.join(' > ');
  };
  const visible = (node) => node instanceof Element &&
    node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const root = document.documentElement;
  const scrolling = document.scrollingElement ?? root;
  const findings = [];
  if (scrolling.scrollWidth - root.clientWidth > 1) {
    findings.push({
      code: 'horizontal-overflow', kind: 'measurement', selector: scrolling.localName,
      extraWidth: scrolling.scrollWidth - root.clientWidth,
    });
  }
  if (root.clientWidth <= 768) {
    for (const node of document.querySelectorAll('button, input, select, textarea, a[href], [role="button"]')) {
      if (findings.length >= 24) break;
      if (!visible(node) || node.matches(':disabled, [aria-disabled="true"], [inert] *')) continue;
      if (node.matches('a[href]') && getComputedStyle(node).display === 'inline') continue;
      const box = node.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44)) {
        findings.push({
          code: 'small-target', kind: 'review', selector: selector(node),
          width: rounded(box.width), height: rounded(box.height), referenceSize: 44,
        });
      }
    }
  }
  for (const animation of document.getAnimations().filter((item) => item.playState === 'running').slice(0, 12)) {
    const timing = animation.effect?.getTiming();
    const node = animation.effect?.target;
    if (visible(node) && timing.iterations === Infinity) {
      findings.push({
        code: 'persistent-reduced-motion', kind: 'review', selector: selector(node),
        animation: animation.animationName ?? 'Web Animation', durationMs: timing.duration, iterations: 'infinite',
      });
    }
  }
  for (const node of [...document.querySelectorAll('section, article, h1, h2, [role="region"]')].slice(0, 100)) {
    if (!visible(node)) continue;
    const style = getComputedStyle(node);
    const effects = [];
    if (style.backgroundImage.includes('gradient(')) effects.push('gradient');
    if (style.boxShadow !== 'none') effects.push('shadow');
    if (style.backdropFilter !== 'none') effects.push('backdrop-filter');
    if (style.filter !== 'none') effects.push('filter');
    if (effects.length >= 3) findings.push({ code: 'stacked-decoration', kind: 'review', selector: selector(node), effects });
    if (findings.length >= 40) break;
  }
  return { width: root.clientWidth, height: root.clientHeight, scrollWidth: scrolling.scrollWidth, findings };
}
