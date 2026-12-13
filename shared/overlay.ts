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
  /** Plain bubble: a solid box blends in */
  bubble?: boolean;
  /** Plain bubble: its inside, as x, y pairs in image pixels; filled instead of the box */
  shape?: number[];
  /** Textured background: the source text to hide, in image pixels */
  cover?: [number, number, number, number];
  /** Colors around the cover: top, right, bottom, left */
  edges?: number[][];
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
const MAX_SHAPE_POINTS = 200;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function color(v: unknown): number[] | undefined {
  if (!Array.isArray(v) || v.length < 3) return undefined;
  const out = v.slice(0, 3).map((n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))));
  return out;
}

/** Cover and edge colors; both or neither. */
function softFill(item: Record<string, unknown>): Pick<OverlayRegion, 'cover' | 'edges'> {
  if (!Array.isArray(item.cover) || item.cover.length !== 4 || !Array.isArray(item.edges) || item.edges.length !== 4) {
    return {};
  }
  const cover = item.cover.map(num);
  const edges = item.edges.map(color);
  if (cover.some((v) => v === null) || edges.some((c) => !c)) return {};
  const [x1, y1, x2, y2] = cover as number[];
  if (x2 <= x1 || y2 <= y1) return {};
  return { cover: [x1, y1, x2, y2], edges: edges as number[][] };
}

/** Bubble outline: at least a triangle, finite numbers in pairs. */
function shapeOf(v: unknown): number[] | undefined {
  if (!Array.isArray(v) || v.length < 6 || v.length % 2 || v.length > 2 * MAX_SHAPE_POINTS) return undefined;
  const pts = v.map(num);
  if (pts.some((p) => p === null)) return undefined;
  return pts as number[];
}

/** Bounds of an outline: x1, y1, x2, y2. */
function shapeBounds(shape: number[]): [number, number, number, number] {
  const xs = shape.filter((_, i) => i % 2 === 0);
  const ys = shape.filter((_, i) => i % 2 === 1);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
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
    const soft = softFill(item);
    const shape = item.bubble === true ? shapeOf(item.shape) : undefined;
    regions.push({
      box: [x1, y1, x2, y2],
      text: item.text.slice(0, MAX_TEXT),
      fg: color(item.fg),
      bg: color(item.bg),
      size: num(item.size) ?? undefined,
      bubble: item.bubble === true,
      ...(shape ? { shape } : {}),
      ...soft,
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
    const moved: OverlayRegion = { ...region, box: [x1, y1 + dy, x2, y2 + dy] };
    if (region.cover) {
      const [cx1, cy1, cx2, cy2] = region.cover;
      moved.cover = [cx1, cy1 + dy, cx2, cy2 + dy];
    }
    if (region.shape) moved.shape = region.shape.map((v, i) => (i % 2 ? v + dy : v));
    group.regions.push(moved);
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
/** Rim fade of a soft fill, share of its short side */
const SOFT_BLUR = 0.1;
const FONT = '"Comic Neue","Comic Sans MS","Chalkboard SE",system-ui,sans-serif';

const rgb = (c: number[] | undefined, fallback: string, alpha = 1): string =>
  c ? `rgba(${c[0]},${c[1]},${c[2]},${alpha})` : fallback;

/** How far two colors are apart. */
const across = (a: number[], b: number[]): number => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0);

export interface OverlayHost {
  /** Draw regions over an image; `key` groups them for removal. */
  add: (img: Element, group: OverlayGroup, key: string) => void;
  /** Remove one key's regions, or everything on the image. */
  remove: (img: Element, key?: string) => void;
  clear: () => void;
  count: () => number;
}

export function createOverlayHost(win: Window, doc: Document): OverlayHost {
  const layers = new Map<Element, Layer>();
  let root: HTMLDivElement | null = null;
  let frame = 0;
  let timer = 0;

  const fit = (box: HTMLDivElement, scale: number): void => {
    const span = box.lastElementChild as HTMLElement | null;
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
      const room = box.dataset.room?.split(',').map(Number);
      if (!fits(lo) && room && room.length === 4) {
        // Too long for the box: use more of the bubble before going past it
        const [rx1, ry1, rx2, ry2] = room;
        const left = parseFloat(box.style.left);
        const top = parseFloat(box.style.top);
        box.style.left = `${rx1}px`;
        box.style.top = `${ry1}px`;
        box.style.width = `${rx2 - rx1}px`;
        box.style.height = `${ry2 - ry1}px`;
        const fill = span.previousElementSibling as HTMLElement | null;
        if (fill) {
          fill.style.left = `${parseFloat(fill.style.left) + left - rx1}px`;
          fill.style.top = `${parseFloat(fill.style.top) + top - ry1}px`;
        }
        delete box.dataset.room;
        fit(box, scale);
        return;
      }
      if (!fits(lo)) {
        // Still too long: grow the box instead of cutting text
        const extra = span.offsetHeight - height;
        box.style.top = `${parseFloat(box.style.top) - extra / 2}px`;
        box.style.height = `${span.offsetHeight}px`;
        // The fill stays over the source text
        const fill = span.previousElementSibling as HTMLElement | null;
        if (fill) fill.style.top = `${parseFloat(fill.style.top) + extra / 2}px`;
        // Text past the bubble: keep it readable over the art
        if (box.dataset.halo) span.style.textShadow = box.dataset.halo;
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
    root.setAttribute('data-rawlate-overlay', '');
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

  const drop = (img: Element): void => {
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
        const soft = region.cover && region.edges;
        const shaped = !soft && region.shape;
        const radius = Math.round(Math.min(x2 - x1, y2 - y1) * (region.bubble ? 0.28 : 0.12));
        box.style.cssText =
          'all:initial;position:absolute;display:flex;align-items:center;justify-content:center;' +
          'box-sizing:border-box;overflow:visible;pointer-events:none;' +
          `left:${x1}px;top:${y1}px;width:${x2 - x1}px;height:${y2 - y1}px;border-radius:${radius}px;` +
          `background:${soft || shaped ? 'transparent' : rgb(region.bg, '#fff', region.bubble ? 1 : 0.88)};`;
        let halo = '';
        if (shaped && region.shape) {
          // Fill the bubble's inside up to its outline, whatever its shape
          const [sx1, sy1, sx2, sy2] = shapeBounds(region.shape);
          const pts: string[] = [];
          for (let i = 0; i < region.shape.length; i += 2) {
            pts.push(`${region.shape[i] - sx1}px ${region.shape[i + 1] - sy1}px`);
          }
          const clip = `polygon(${pts.join(',')})`;
          const fill = doc.createElement('div');
          fill.style.cssText =
            'all:initial;position:absolute;pointer-events:none;' +
            `left:${sx1 - x1}px;top:${sy1 - y1}px;width:${sx2 - sx1}px;height:${sy2 - sy1}px;` +
            `background:${rgb(region.bg, '#fff')};-webkit-clip-path:${clip};clip-path:${clip};`;
          box.appendChild(fill);
          // Room for long text: most of the bubble, inside its curve
          const ix = (sx2 - sx1) * 0.07;
          const iy = (sy2 - sy1) * 0.07;
          const room = [sx1 + ix, sy1 + iy, sx2 - ix, sy2 - iy].map((v) => Math.round(v));
          if (room[2] - room[0] > x2 - x1 || room[3] - room[1] > y2 - y1) box.dataset.room = room.join(',');
          const c = rgb(region.bg, '#fff');
          box.dataset.halo = `0 0 .08em ${c},0 0 .16em ${c},0 0 .28em ${c}`;
        }
        if (region.cover && region.edges) {
          // Patch in the surrounding colors along their stronger slope, faded at the rim,
          // over the source text only
          const [cx1, cy1, cx2, cy2] = region.cover;
          const [top, right, bottom, left] = region.edges;
          const blur = Math.max(2, Math.round(Math.min(cx2 - cx1, cy2 - cy1) * SOFT_BLUR));
          const fill = doc.createElement('div');
          fill.style.cssText =
            'all:initial;position:absolute;pointer-events:none;' +
            `left:${cx1 - x1 - 2 * blur}px;top:${cy1 - y1 - 2 * blur}px;` +
            `width:${cx2 - cx1 + 4 * blur}px;height:${cy2 - cy1 + 4 * blur}px;` +
            `border-radius:${2 * blur}px;filter:blur(${blur}px);` +
            `background:${
              across(left, right) > across(top, bottom)
                ? `linear-gradient(to right,${rgb(left, '#fff')},${rgb(right, '#fff')})`
                : `linear-gradient(to bottom,${rgb(top, '#fff')},${rgb(bottom, '#fff')})`
            };`;
          box.appendChild(fill);
          // Text may run past the patch: outline it in the patch color
          const c = rgb(region.bg, '#fff');
          halo = `position:relative;text-shadow:0 0 .08em ${c},0 0 .16em ${c},0 0 .28em ${c},0 0 .45em ${c};`;
        }
        const span = doc.createElement('span');
        span.textContent = region.text;
        span.style.cssText =
          'all:initial;display:block;max-width:100%;text-align:center;' +
          `font-family:${FONT};font-weight:700;line-height:1.15;color:${rgb(region.fg, '#000')};` +
          `position:relative;${halo}`;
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
