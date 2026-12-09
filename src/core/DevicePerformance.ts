/** Shared capability check for render and content budgets. Input mode is resolved separately. */
export function isLowPowerDevice(): boolean {
  const nav = navigator as Navigator & { deviceMemory?: number; hardwareConcurrency?: number };
  const limitedMemory = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4;
  const limitedCpu = typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4;
  // A phone/tablet is not automatically a low-power device. Recent mobile
  // GPUs can render above 1x DPR; capability limits and the runtime frametime
  // controller decide when to lower resolution instead of the UA string.
  return limitedMemory || limitedCpu;
}

/** Detect common integrated adapters when the runtime exposes the WebGL name. */
export function isIntegratedGraphicsAdapter(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  try {
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null;
    // Browsers can hide the adapter string for privacy. Treat an unknown
    // adapter conservatively: desktop integrated GPUs and software renderers
    // otherwise start with MSAA and dynamic shadows enabled, then hitch while
    // the adaptive controller waits to detect the first slow frames.
    if (!debugInfo) return true;
    const rendererName = String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? '');
    if (!rendererName) return true;
    if (/SwiftShader|llvmpipe|softwar(?:e|e rasterizer)|basic render driver/i.test(rendererName)) return true;
    return /Radeon\s*\(TM\)\s*Graphics|Radeon\s+Graphics|Intel.*(?:UHD|Iris|Arc\s+Graphics)|Apple\s+M\d+/i.test(rendererName);
  } catch {
    return true;
  }
}

/** Device class is still useful for fixed-cost effects such as MSAA and shadows. */
export function isMobileDevice(): boolean {
  const nav = navigator as Navigator & { userAgent?: string };
  const mobileBrowser = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent ?? '');
  const touchFirst = (navigator.maxTouchPoints ?? 0) > 0 &&
    (window.matchMedia?.('(pointer: coarse)').matches ?? false) &&
    !(window.matchMedia?.('(pointer: fine)').matches ?? false);
  return mobileBrowser || touchFirst;
}

export function renderPixelRatio(quality = 1): number {
  // Keep the framebuffer close to native density on phones while allowing
  // quality/adaptive scaling to reduce GPU work when frame times rise. The old
  // nested 0.9 floors effectively ignored adaptive resolution on mobile.
  const lowPower = isLowPowerDevice();
  const mobile = isMobileDevice();
  // Treat mobile framebuffer cost as a first-frame budget, not something the
  // adaptive controller can only reduce after the player already sees stutter.
  // CSS still lays out controls at native resolution; the 3D scene uses a
  // modestly lower pixel density that can recover on devices with headroom.
  const cap = mobile ? 1 : (lowPower ? 1 : 1.5);
  const deviceRatio = Math.min(window.devicePixelRatio || 1, cap);
  // Let the adaptive controller spend GPU fill-rate when a phone misses its
  // frame budget. DOM/HUD controls remain at CSS resolution and stay sharp.
  const minimumPixelRatio = mobile ? 0.6 : 0.65;
  const qualityScale = clampRenderQuality(quality);
  return Math.min(cap, Math.max(minimumPixelRatio, deviceRatio * qualityScale));
}

function clampRenderQuality(quality: number): number {
  return Math.max(0.55, Math.min(1, Number.isFinite(quality) ? quality : 1));
}
