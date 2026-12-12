// Shared components (#120). Plain DOM built with h(); classes in style.css.
import { api } from "./api";
import { h } from "./dom";

type Child = Node | string | null | false | undefined;

/** Main column plus the right rail (below it on phones). */
export function page(main: Child[], rail: Child[] = []): HTMLElement {
  return h("div", { class: "page" }, h("div", {}, ...main), h("aside", { class: "rail" }, ...rail));
}

export function pageHead(title: string, ...rest: Child[]): HTMLElement {
  return h("div", { class: "page-head" }, h("h1", {}, title), ...rest);
}

export function railSection(title: string, ...children: Child[]): HTMLElement {
  return h("section", {}, h("h2", { class: "rail-title" }, title), ...children);
}

/** The × in the corner of a rail section. */
export function closeButton(label: string, onclick: () => void): HTMLElement {
  return h("button", { type: "button", class: "icon-btn absolute -top-1 right-0 text-2xl", "aria-label": label, title: label, onclick }, "×");
}

/** Label/value pairs, e.g. queue stats. */
export function kv(pairs: [string, Child][]): HTMLElement {
  return h("dl", { class: "kv" }, ...pairs.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
}

/** Underlined text filters; `onPick` gets the chosen value. */
export function filters(
  label: string,
  options: [value: string, text: string][],
  current: string,
  onPick: (value: string) => void,
): HTMLElement {
  return h(
    "div",
    { class: "filters", role: "group", "aria-label": label },
    ...options.map(([value, text]) =>
      h("button", { type: "button", "aria-pressed": String(value === current), onclick: () => onPick(value) }, text),
    ),
  );
}

// live = happening now (warm, a turning record); wait = queued (hollow dot);
// accent = picked by the user (in the cart).
export type Tone = "ok" | "wait" | "err" | "live" | "idle" | "accent";
const TONE: Record<Tone, string> = {
  ok: "text-success",
  wait: "wait text-muted",
  err: "text-error",
  live: "live text-live",
  idle: "text-muted",
  accent: "text-accent",
};

/** A state: its mark plus its words, never colour alone. */
export function state(text: string, tone: Tone): HTMLElement {
  return h("span", { class: `state ${TONE[tone]}` }, tone === "live" && h("span", { class: "rec", "aria-hidden": "true" }), text);
}

/** Small outlined label, e.g. a matcher mark. */
export function tag(text: string, tone?: Tone): HTMLElement {
  return h("span", { class: tone ? `tag ${TONE[tone]}` : "tag" }, text);
}

/** Initials, with the cover image over them once it loads (`src`, from
 *  Post-Vinyl only); the cover's colour then tints its row (`--art`). */
export function cover(title: string, src?: string): HTMLElement {
  const words = title.replace(/[^\p{L}\p{N}\s]/gu, "").split(/\s+/).filter(Boolean);
  const initials = words.map((w) => w[0]).join("").slice(0, 2);
  const el = h("span", { class: "cover relative overflow-hidden", "aria-hidden": "true" }, initials.toUpperCase());
  if (src) {
    const img = h("img", { src, alt: "", loading: "lazy", decoding: "async", class: "absolute inset-0 size-full object-cover opacity-0 transition-opacity" });
    img.addEventListener("load", () => {
      img.classList.remove("opacity-0");
      const colour = coverColour(img);
      const holder = el.closest<HTMLElement>(".row, .activity, .tile");
      if (colour && holder) holder.style.setProperty("--art", colour);
    });
    img.addEventListener("error", () => img.remove()); // no cover: the initials stay
    el.append(img);
  }
  return el;
}

/** The cover's main colour, read in the browser: the average of a tiny copy,
 *  without near-black and near-white pixels, darkened a little to sit in the
 *  dark theme. Same-origin images only, so the canvas stays readable. */
function coverColour(img: HTMLImageElement): string | null {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 12;
    const g = c.getContext("2d", { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(img, 0, 0, 12, 12);
    const px = g.getImageData(0, 0, 12, 12).data;
    let r = 0, gr = 0, b = 0, n = 0;
    for (let i = 0; i < px.length; i += 4) {
      const lum = (px[i] + px[i + 1] + px[i + 2]) / 3;
      if (lum < 24 || lum > 232) continue;
      r += px[i]; gr += px[i + 1]; b += px[i + 2]; n++;
    }
    if (!n) return null;
    const k = 0.85 / n;
    return `rgb(${Math.round(r * k)} ${Math.round(gr * k)} ${Math.round(b * k)})`;
  } catch {
    return null;
  }
}

/** Transfer progress as words: "62% · 1.2 MB/s". */
export function progress(fraction: number, speed = ""): HTMLElement {
  const pct = `${Math.round(fraction * 100)}%`;
  return h("span", { class: "font-mono text-muted" }, speed ? `${pct} · ${speed}` : pct);
}

/** A song row, written like a sleeve: side/track before the title, the artist
 *  as a small-caps credit, then the album. */
export function row(opts: {
  title: string;
  artist: string;
  album?: string;
  side?: string;
  art?: string;
  cover?: string; // image URL, Post-Vinyl's own
  selected?: boolean;
  extra?: Child;
  state?: Child;
  action?: Child;
}): HTMLElement {
  return h(
    "div",
    { class: opts.selected ? "row selected" : "row", style: opts.art ? `--art:${opts.art}` : false },
    cover(opts.title, opts.cover),
    h(
      "div",
      { class: "min-w-0" },
      h("div", { class: "title" }, opts.side && h("span", { class: "side" }, opts.side), opts.title),
      h("div", { class: "sub" }, h("span", { class: "credit" }, opts.artist), opts.album && ` · ${opts.album}`),
    ),
    h("div", { class: "row-extra min-w-0" }, opts.extra),
    opts.state ?? h("span"),
    opts.action ?? h("span"),
  );
}

export function iconButton(label: string, glyph: string, onclick: () => void): HTMLElement {
  return h("button", { type: "button", class: "icon-btn", "aria-label": label, title: label, onclick }, glyph);
}

export function button(text: string, onclick: () => void, kind: "primary" | "quiet" | "danger" = "quiet"): HTMLButtonElement {
  const cls = { primary: "btn btn-primary btn-sm", quiet: "btn btn-outline btn-sm border-line", danger: "btn btn-outline btn-sm border-line text-error" };
  return h("button", { type: "button", class: cls[kind], onclick }, text);
}

/** A slider that shows its value next to it, updated while dragging. */
export function slider(label: string, value: number, min: number, max: number, step = 1, onChange?: (value: number) => void): HTMLElement {
  const out = h("output", { class: "w-10 text-right font-mono" }, String(value));
  const input = h("input", {
    type: "range",
    class: "range range-xs range-accent flex-1",
    min: String(min),
    max: String(max),
    step: String(step),
    value: String(value),
    "aria-label": label,
    oninput: () => (out.textContent = input.value),
    onchange: () => onChange?.(Number(input.value)),
  });
  return h("div", { class: "flex items-center gap-3" }, input, out);
}

/** Setting row: label and help on the left, the control on the right. */
export function setting(label: string, help: string, control: Node, restart = false, stacked = false): HTMLElement {
  return h(
    "div",
    { class: stacked ? "setting setting-stacked" : "setting" },
    h(
      "div",
      {},
      h("div", {}, label),
      h("div", { class: "text-muted" }, help),
      restart && h("div", { class: "text-xs text-muted italic" }, "Applies at the next restart"),
    ),
    control,
  );
}

/** Ask before something that can't be undone; resolves true on confirm. */
export function confirm(question: string, action: string): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = h(
      "dialog",
      { class: "modal" },
      h(
        "div",
        { class: "modal-box bg-base-200 border border-line" },
        h("p", {}, question),
        h(
          "div",
          { class: "modal-action" },
          button("Cancel", () => dialog.close()),
          button(action, () => ((ok = true), dialog.close()), "primary"),
        ),
      ),
    );
    let ok = false;
    dialog.addEventListener("close", () => (dialog.remove(), resolve(ok)));
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** A small dialog of text inputs; resolves to their values, or null if cancelled. */
export function modalForm(
  title: string,
  action: string,
  fields: { label: string; name: string; type: string; autocomplete: string }[],
): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    let values: Record<string, string> | null = null;
    const form = h(
      "form",
      {
        class: "flex flex-col gap-2",
        onsubmit: (event: Event) => {
          event.preventDefault();
          values = Object.fromEntries(new FormData(form).entries()) as Record<string, string>;
          dialog.close();
        },
      },
      h("p", { class: "mb-2" }, title),
      ...fields.map((f) => h("input", { class: "input w-full", ...f, required: true, placeholder: f.label, "aria-label": f.label })),
      h(
        "div",
        { class: "modal-action" },
        h("button", { class: "btn", type: "button", onclick: () => dialog.close() }, "Cancel"),
        h("button", { class: "btn btn-primary", type: "submit" }, action),
      ),
    );
    const dialog = h("dialog", { class: "modal" }, h("div", { class: "modal-box bg-base-200 border border-line" }, form));
    dialog.addEventListener("close", () => (dialog.remove(), resolve(values)));
    document.body.append(dialog);
    dialog.showModal();
  });
}

const toasts = h("div", { class: "toast toast-end bottom-16 z-20", role: "status", "aria-live": "polite" });
/** Short message in the corner; errors stay until clicked. */
export function toast(text: string, tone: "ok" | "err" = "ok"): void {
  if (!toasts.isConnected) document.body.append(toasts);
  const el = h(
    "div",
    { class: `alert ${tone === "err" ? "alert-error" : "bg-base-300 border-line"} cursor-pointer`, onclick: () => el.remove() },
    text,
  );
  toasts.append(el);
  if (tone === "ok") setTimeout(() => el.remove(), 4000);
}

/** Page controls: ← · "page x of y" · →, plus a count. `go` gets the new page. */
export function pager(page: number, pages: number, count: string, go: (page: number) => void): HTMLElement {
  return h(
    "nav",
    { class: "mt-3 flex items-center gap-3 text-sm text-muted", "aria-label": "Pages" },
    pages > 1 && h("button", { type: "button", class: "btn btn-ghost btn-sm", disabled: page <= 1, "aria-label": "Previous page", onclick: () => go(page - 1) }, "←"),
    h("span", {}, pages > 1 ? `${count} · page ${page} of ${pages}` : count),
    pages > 1 && h("button", { type: "button", class: "btn btn-ghost btn-sm", disabled: page >= pages, "aria-label": "Next page", onclick: () => go(page + 1) }, "→"),
  );
}

// One page size for every list: the user's "lists.page_size" setting
// (read at login and after Settings are saved).
let size = 20;
export const pageSize = () => size;
export async function loadPageSize(): Promise<void> {
  try {
    const s = await api<Record<string, unknown>>("GET", "/api/me/settings");
    if (typeof s["lists.page_size"] === "number") size = s["lists.page_size"];
  } catch {
    // keep the last size
  }
}

/** A list that arrives whole, shown a page at a time. A row given as a function
 *  is built when its page opens, so its cover loads only then. */
export function paged(items: (Node | (() => Node))[], noun: [string, string], cls = "rows", perPage = pageSize()): HTMLElement {
  const list = h("div", { class: cls });
  const el = h("div", {}, list);
  const pages = Math.max(1, Math.ceil(items.length / perPage));
  const count = `${items.length} ${items.length === 1 ? noun[0] : noun[1]}`;
  const show = (page: number) => {
    list.replaceChildren(...items.slice((page - 1) * perPage, page * perPage).map((i) => (typeof i === "function" ? i() : i)));
    el.replaceChildren(list, pager(page, pages, count, (p) => {
      show(p);
      el.scrollIntoView({ block: "nearest" });
    }));
  };
  show(1);
  return el;
}
