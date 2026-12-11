// Translated text boxes drawn over the original images.
// Used by the app's WebView runtime; no dependencies.

export interface OverlayRegion {
  /** x1, y1, x2, y2 in image pixels */
  box: [number, number, number, number];
  text: string;
  fg?: number[];
  bg?: number[];
  /** Source glyph size */
  size?: number;
  bubble?: boolean;
}

export interface PageOverlay {
  index: number;
  w: number;
  h: number;
  regions: OverlayRegion[];
  /** Stitched strips: [source image, source y, strip y, height] */
  spans: [number, number, number, number][] | null;
}

/** Regions of one page image, in that image's pixels. */
export interface OverlayGroup {
  image: number;
  w: number;
  regions: OverlayRegion[];
}

const MAX_REGIONS = 400;
const MAX_TEXT = 2000;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function color(v: unknown): number[] | undefined {
  if (!Array.isArray(v) || v.length < 3) return undefined;
  const out = v.slice(0, 3).map((n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))));
  return out;
}

/** Validate a server overlay. */
export function parseOverlay(raw: unknown): PageOverlay | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const w = num(o.w);
  const h = num(o.h);
  if (!Number.isInteger(o.index) || !w || !h || w <= 0 || h <= 0 || !Array.isArray(o.regions)) return null;
  const regions: OverlayRegion[] = [];
  for (const item of o.regions.slice(0, MAX_REGIONS) as Record<string, unknown>[]) {
    if (!item || typeof item.text !== 'string' || !Array.isArray(item.box) || item.box.length !== 4) continue;
    const box = item.box.map(num);
    if (box.some((v) => v === null)) continue;
    const [x1, y1, x2, y2] = box as number[];
    if (x2 <= x1 || y2 <= y1) continue;
    regions.push({
      box: [x1, y1, x2, y2],
      text: item.text.slice(0, MAX_TEXT),
      fg: color(item.fg),
      bg: color(item.bg),
      size: num(item.size) ?? undefined,
      bubble: item.bubble === true,
    });
  }
  let spans: PageOverlay['spans'] = null;
  if (Array.isArray(o.spans)) {
    spans = [];
    for (const s of o.spans as unknown[]) {
      if (!Array.isArray(s) || s.length !== 4 || s.some((v) => !Number.isInteger(v) || (v as number) < 0)) return null;
      spans.push(s as [number, number, number, number]);
    }
  }
  return { index: o.index as number, w, h, regions, spans };
}

/**
 * Split a page overlay per source image.
 * `position` is the page's place in the chapter (0-based); it is the image
 * index when the chapter was not restitched.
 */
export function groupOverlay(overlay: PageOverlay, position: number): OverlayGroup[] {
  if (!overlay.spans) return [{ image: position, w: overlay.w, regions: overlay.regions }];
  const groups = new Map<number, OverlayGroup>();
  for (const region of overlay.regions) {
    const [x1, y1, x2, y2] = region.box;
    const cy = (y1 + y2) / 2;
    const span = overlay.spans.find(([, , stripY, height]) => cy >= stripY && cy < stripY + height);
    if (!span) continue;
    const [image, sourceY, stripY] = span;
    const dy = sourceY - stripY;
    let group = groups.get(image);
    if (!group) {
      group = { image, w: overlay.w, regions: [] };
      groups.set(image, group);
    }
    group.regions.push({ ...region, box: [x1, y1 + dy, x2, y2 + dy] });
  }
  return [...groups.values()];
}

// ---------- DOM ----------

interface Layer {
  el: HTMLDivElement;
  w: number;
  /** Boxes waiting for a first fit */
  pending: HTMLDivElement[];
}

/** On-screen text never smaller than this */
const MIN_SCREEN_PX = 9;
const FONT = '"Comic Neue","Comic Sans MS","Chalkboard SE",system-ui,sans-serif';

const rgb = (c: number[] | undefined, fallback: string, alpha = 1): string =>
  c ? `rgba(${c[0]},${c[1]},${c[2]},${alpha})` : fallback;

export interface OverlayHost {
  /** Draw regions over an image; `key` groups them for removal. */
  add: (img: HTMLImageElement, group: OverlayGroup, key: string) => void;
  /** Remove one key's regions, or everything on the image. */
  remove: (img: HTMLImageElement, key?: string) => void;
  clear: () => void;
  count: () => number;
}

export function createOverlayHost(win: Window, doc: Document): OverlayHost {
  const layers = new Map<HTMLImageElement, Layer>();
  let root: HTMLDivElement | null = null;
  let frame = 0;
  let timer = 0;

  const fit = (box: HTMLDivElement, scale: number): void => {
    const span = box.firstElementChild as HTMLElement | null;
    if (!span) return;
    const width = box.clientWidth;
    const height = box.clientHeight;
    const hint = Number(box.dataset.size) || 0;
    const min = MIN_SCREEN_PX / Math.max(scale, 0.05);
    let lo = min;
    let hi = Math.max(min, Math.min(height * 0.9, hint ? hint * 1.3 : height));
    const fits = (px: number): boolean => {
      span.style.fontSize = `${px}px`;
      return span.offsetHeight <= height && span.scrollWidth <= width;
    };
    if (!fits(hi)) {
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      if (!fits(lo)) {
        // Still too long: grow the box instead of cutting text
        const extra = span.offsetHeight - height;
        box.style.top = `${parseFloat(box.style.top) - extra / 2}px`;
        box.style.height = `${span.offsetHeight}px`;
      }
    }
  };

  const place = (): void => {
    frame = 0;
    layers.forEach((layer, img) => {
      const r = img.getBoundingClientRect();
      if (!img.isConnected || r.width < 2 || r.height < 2) {
        layer.el.style.display = 'none';
        return;
      }
      const scale = r.width / layer.w;
      layer.el.style.display = 'block';
      layer.el.style.transform = `translate(${r.left + win.scrollX}px,${r.top + win.scrollY}px) scale(${scale})`;
      if (layer.pending.length) layer.pending.splice(0).forEach((box) => fit(box, scale));
    });
  };

  const schedule = (): void => {
    if (!frame) frame = win.requestAnimationFrame(place);
  };

  const start = (): void => {
    if (root) return;
    root = doc.createElement('div');
    root.setAttribute('data-panelingo-overlay', '');
    root.style.cssText =
      'all:initial;position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:900;';
    doc.documentElement.appendChild(root);
    win.addEventListener('scroll', schedule, { capture: true, passive: true });
    win.addEventListener('resize', schedule);
    doc.addEventListener('load', schedule, true); // lazy images shift the layout
    timer = win.setInterval(schedule, 700);
  };

  const stop = (): void => {
    if (!root) return;
    win.removeEventListener('scroll', schedule, { capture: true } as EventListenerOptions);
    win.removeEventListener('resize', schedule);
    doc.removeEventListener('load', schedule, true);
    win.clearInterval(timer);
    root.remove();
    root = null;
  };

  const drop = (img: HTMLImageElement): void => {
    const layer = layers.get(img);
    if (!layer) return;
    layer.el.remove();
    layers.delete(img);
    if (!layers.size) stop();
  };

  return {
    add(img, group, key) {
      if (!group.regions.length || group.w <= 0) return;
      start();
      let layer = layers.get(img);
      if (!layer) {
        const el = doc.createElement('div');
        el.style.cssText =
          'all:initial;position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;pointer-events:none;display:none;';
        root?.appendChild(el);
        layer = { el, w: group.w, pending: [] };
        layers.set(img, layer);
      }
      for (const region of group.regions) {
        const [x1, y1, x2, y2] = region.box;
        const box = doc.createElement('div');
        box.dataset.key = key;
        if (region.size) box.dataset.size = String(region.size);
        const radius = Math.round(Math.min(x2 - x1, y2 - y1) * (region.bubble ? 0.28 : 0.12));
        box.style.cssText =
          'all:initial;position:absolute;display:flex;align-items:center;justify-content:center;' +
          'box-sizing:border-box;overflow:visible;pointer-events:none;' +
          `left:${x1}px;top:${y1}px;width:${x2 - x1}px;height:${y2 - y1}px;border-radius:${radius}px;` +
          `background:${rgb(region.bg, '#fff', region.bubble ? 1 : 0.88)};`;
        const span = doc.createElement('span');
        span.textContent = region.text;
        span.style.cssText =
          'all:initial;display:block;max-width:100%;text-align:center;' +
          `font-family:${FONT};font-weight:700;line-height:1.15;color:${rgb(region.fg, '#000')};`;
        box.appendChild(span);
        layer.el.appendChild(box);
        layer.pending.push(box);
      }
      schedule();
    },
    remove(img, key) {
      const layer = layers.get(img);
      if (!layer) return;
      if (key !== undefined) {
        Array.from(layer.el.children).forEach((child) => {
          if ((child as HTMLElement).dataset.key === key) child.remove();
        });
        layer.pending = layer.pending.filter((box) => box.isConnected);
        if (layer.el.children.length) return;
      }
      drop(img);
    },
    clear() {
      Array.from(layers.keys()).forEach(drop);
    },
    count: () => layers.size,
  };
}
