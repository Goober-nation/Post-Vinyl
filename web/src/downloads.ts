// Downloads tab (#123): the user's downloads (admins: everyone's), polled
// while the tab is open, with live progress; a picked download's attempts in
// the rail with next peer / drop / re-request; the queue's pause for admins;
// the bottom bar shows what is downloading now. What is shown lives in the
// hash (#/files?state=…&page=…&everyone=1&id=…).
import { ApiError, api, type Schemas } from "./api";
import { h } from "./dom";
import { coverUrl, fileViews } from "./files";
import { button, closeButton, confirm, cover, filters, kv, pageHead, pager, pageSize, paged, railSection, row, state, toast, type Tone } from "./ui";

const WATCH_MS = 5_000;
const NOT_FOUND_MS = 10_000;

const POLL_MS = 1500;
type Item = Schemas["QueueItem"];
type Me = Schemas["Me"];

const STATES: [string, string][] = [
  ["", "All"],
  ["downloading", "Downloading"],
  ["queued", "Queued"],
  ["importing", "Importing"],
  ["failed", "Failed"],
  ["completed", "Done"],
  ["cancelled", "Dropped"],
];
const TONE: Record<string, Tone> = { downloading: "live", queued: "wait", importing: "live", completed: "ok", failed: "err", cancelled: "idle" };
const LABEL: Record<string, string> = { downloading: "Downloading", queued: "Queued", importing: "Importing", completed: "Done", failed: "Failed", cancelled: "Dropped" };

function params(): URLSearchParams {
  return new URLSearchParams(location.hash.split("?")[1] ?? "");
}
function go(change: Record<string, string>): void {
  const p = params();
  for (const [k, v] of Object.entries(change)) v ? p.set(k, v) : p.delete(k);
  location.hash = `#/files?${p}`;
}

// opens or closes a row's details in place: the hash follows without a redraw,
// so the list doesn't flash
let select: (id: number) => void = () => {};

export function downloadsPage(me: Me): HTMLElement {
  const p = params();
  // no state in the URL: the server uses the user's own default (settings)
  const stateFilter = p.get("state");
  const page = Math.max(1, Number(p.get("page")) || 1);
  const everyone = me.is_admin && p.get("everyone") === "1";
  let selected = Number(p.get("id")) || 0;

  const list = h("div", { class: "rows" }, h("p", { class: "py-2 text-muted", role: "status" }, "Loading…"));
  const pages = h("div");
  const detail = h("div");
  const bar = h("div");
  // without a state in the URL the server applies the user's default filter;
  // read it so the matching filter shows as chosen
  const notFound = h("div");
  const stateTabs = h("div", { class: "ml-auto" });
  const drawTabs = (current: string) =>
    stateTabs.replaceChildren(filters("State", STATES, current, (v) => go({ state: v || "all", page: "" })));
  if (stateFilter !== null) drawTabs(stateFilter === "all" ? "" : stateFilter);
  else void api<Record<string, unknown>>("GET", "/api/me/settings").then((s) => drawTabs(String(s["downloads.state"] ?? "")), () => drawTabs(""));
  const head = pageHead(
    "Files",
  );
  const controls = h("div", { class: "mb-3 flex flex-wrap items-center gap-3" },
    stateTabs,
    h(
      "label",
      { class: "flex items-center gap-2 text-muted" },
      h("input", {
        type: "checkbox",
        class: "toggle toggle-xs",
        checked: everyone,
        onchange: (e: Event) => (me.is_admin ? go({ everyone: (e.target as HTMLInputElement).checked ? "1" : "", page: "" }) : (toast("Admins only.", "err"), ((e.target as HTMLInputElement).checked = false))),
      }),
      "Everyone's",
    ),
  );
  const el = h(
    "div",
    {},
    h("div", { class: "center-main" }, head, fileViews(true), controls, list, pages, notFound),
    h("aside", { class: "side-rail rail" }, detail, queueRail(me)),
    bar,
  );

  select = (id) => {
    selected = id;
    const q = params();
    if (id) q.set("id", String(id));
    else q.delete("id");
    history.replaceState(null, "", `#/files?${q}`);
    list.querySelectorAll<HTMLElement>(".row").forEach((r) => r.classList.toggle("selected", r.dataset.id === String(id)));
    if (id) void showDetail(detail, id).then(() => innerWidth < 1280 && detail.scrollIntoView({ behavior: "smooth" }));
    else detail.replaceChildren();
  };

  void loadNotFound(notFound);
  const notFoundTimer = window.setInterval(() => (el.isConnected ? void loadNotFound(notFound) : clearInterval(notFoundTimer)), NOT_FOUND_MS);

  let last = "";
  let polls = 0;
  const poll = async () => {
    // the open details follow too, less often: they ask the peer its queue place
    if (selected && ++polls % 4 === 0 && el.isConnected) void showDetail(detail, selected);
    if (!el.isConnected && last) return; // the tab was left: stop
    const q = new URLSearchParams({ page: String(page), page_size: String(pageSize()) });
    if (stateFilter !== null) q.set("state", stateFilter === "all" ? "" : stateFilter);
    if (everyone) q.set("everyone", "true");
    try {
      // the bar shows what is downloading whatever the filter, so it asks on its own
      const running = new URLSearchParams({ state: "downloading", page_size: "5" });
      if (everyone) running.set("everyone", "true");
      const [r, now] = await Promise.all([
        api<Schemas["QueuePage"]>("GET", `/api/downloads?${q}`),
        api<Schemas["QueuePage"]>("GET", `/api/downloads?${running}`),
      ]);
      const sig = JSON.stringify([r, now]);
      if (sig !== last) {
        // redraw only on change, so hover and focus survive the polling
        last = sig;
        list.replaceChildren(...(r.items.length ? r.items.map((it) => itemRow(it, it.id === selected, everyone)) : [h("p", { class: "py-2 text-muted" }, "No downloads here.")]));
        pages.replaceChildren(pager(page, Math.max(1, Math.ceil(r.total / r.page_size)), `${r.total} ${r.total === 1 ? "download" : "downloads"}`, (n) => go({ page: String(n) })));
        bar.replaceChildren(activityBar(now));
      }
    } catch (e) {
      list.replaceChildren(h("div", { role: "alert", class: "alert alert-error" }, e instanceof ApiError ? e.message : "Can't reach Post-Vinyl."));
    }
    setTimeout(() => void poll(), POLL_MS);
  };
  void poll();
  // on narrower screens the details sit below the list: bring them into view
  if (selected) void showDetail(detail, selected).then(() => innerWidth < 1280 && detail.scrollIntoView({ behavior: "smooth" }));
  return el;
}

// ── requests no source could find ───────────────────────────────────────

async function loadNotFound(el: HTMLElement): Promise<void> {
  try {
    const { items } = await api<Schemas["RequestPage"]>("GET", "/api/requests?track_state=notFound&page_size=100");
    const sig = JSON.stringify(items.map((r) => r.id));
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    el.replaceChildren(
      items.length
        ? h(
            "section",
            { class: "mt-10" },
            h("h2", { class: "rail-title" }, "Not found"),
            paged(
              items.map((r) => {
                const again = button("Request again", async () => {
                  try {
                    await api("POST", `/api/requests/${r.id}/re-request`);
                    toast("Requested again.");
                    void loadNotFound(el);
                  } catch (e) {
                    toast(e instanceof ApiError ? e.message : "Can't reach Post-Vinyl.", "err");
                  }
                });
                const line = row({ title: r.title ?? r.query ?? `Request ${r.id}`, artist: r.artist ?? "Unknown artist", state: state("Not found", "err"), action: again });
                line.classList.add("user-row");
                return line;
              }),
              ["request", "requests"],
            ),
          )
        : "",
    );
  } catch {
    // the next look tries again
  }
}

// ── the list ────────────────────────────────────────────────────────────

const mb = (b: number) => `${(b / 1e6).toFixed(1)} MB`;
const speed = (bps: number) => (bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} MB/s` : `${Math.round(bps / 1e3)} KB/s`);

function progressText(it: Item): string {
  const p = it.progress;
  if (!p) return "";
  if (p.place_in_queue != null) return p.place_in_queue === 0 ? "next in the peer's queue" : `#${p.place_in_queue} in the peer's queue`;
  if (!p.size) return "";
  if (!p.bytes_transferred && !p.average_speed) return "waiting to start"; // queued or initializing at slskd
  return `${Math.round((100 * p.bytes_transferred) / p.size)}% · ${speed(p.average_speed)}`;
}

function itemRow(it: Item, selected: boolean, everyone: boolean): HTMLElement {
  const title = it.title ?? it.current?.filename.split(/[\\/]/).pop() ?? `Request ${it.request_id}`;
  const r = row({
    title,
    artist: everyone ? `${it.artist ?? "Unknown artist"} · for ${it.username}` : (it.artist ?? "Unknown artist"),
    selected,
    cover: it.library_id ? coverUrl(it.library_id, 80) : undefined,
    extra: h("span", { class: "sub font-mono" }, progressText(it) || (it.attempts > 1 ? `${it.attempts} peers tried` : "")),
    state: state(LABEL[it.state] ?? it.state, TONE[it.state] ?? "idle"),
    action: h("button", { type: "button", class: "icon-btn", "aria-label": `Details of ${title}`, onclick: () => select(it.id) }, "›"),
  });
  r.dataset.id = String(it.id);
  r.classList.add("cursor-pointer");
  r.addEventListener("click", (e) => {
    if (!(e.target as Element).closest("button")) select(it.id);
  });
  return r;
}


// ── the bottom bar: what is downloading now ─────────────────────────────

function activityBar(running: Schemas["QueuePage"]): HTMLElement | string {
  const now = running.items[0];
  if (!now) return "";
  const p = now.progress;
  const pct = p && p.size ? Math.round((100 * p.bytes_transferred) / p.size) : 0;
  return h(
    "div",
    { class: "activity", "aria-label": "Downloading now" },
    h("span", { class: "state live text-live" }, h("span", { class: "rec", "aria-hidden": "true" })),
    cover(now.title ?? "", now.library_id ? coverUrl(now.library_id, 80) : undefined),
    h("span", { class: "min-w-0 truncate" }, h("b", { class: "font-medium" }, now.title ?? "…"), h("span", { class: "text-muted" }, ` · ${now.artist ?? ""}`)),
    h("div", { class: "hidden h-[3px] max-w-90 flex-1 overflow-hidden rounded bg-base-300 md:block", role: "progressbar", "aria-valuenow": String(pct) }, h("span", { class: "block h-full bg-live", style: `width:${pct}%` })),
    h("span", { class: "font-mono text-muted" }, `${pct}%`),
    h("span", { class: "ml-auto hidden text-muted sm:inline" }, `${running.total} downloading`),
  );
}

// ── the rail: one download's attempts, the queue ────────────────────────

async function showDetail(el: HTMLElement, id: number): Promise<void> {
  try {
    const d = await api<Schemas["DownloadDetail"]>("GET", `/api/downloads/${id}`);
    const it = d.item;
    const close = closeButton("Close details", () => select(0));
    const act = (label: string, fn: () => Promise<unknown>, done: string, kind: "primary" | "quiet" | "danger" = "quiet") =>
      button(label, async () => {
        try {
          await fn();
          toast(done);
          void showDetail(el, id);
        } catch (e) {
          toast(e instanceof ApiError ? e.message : "Can't reach Post-Vinyl.", "err");
        }
      }, kind);
    const running = it.state === "downloading" || it.state === "queued";
    const ended = it.state === "failed" || it.state === "cancelled";
    const names: Record<string, string> = { slskd: "Soulseek", yandex: "Yandex Music", soundcloud: "SoundCloud", jiosaavn: "JioSaavn" };
    const sourceId = it.source.replace(/^mornye:/, "");
    const source = names[sourceId] ?? sourceId;
    const metadata: [string, string | HTMLElement][] = [["Source", source]];
    const file = d.file;
    if (file?.album) metadata.push(["Album", file.album]);
    if (file?.duration_s) {
      const seconds = Math.round(file.duration_s);
      metadata.push(["Duration", `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`]);
    }
    if (file?.filename) metadata.push(["File", h("span", { class: "break-all", title: file.filename }, file.filename)]);
    if (file?.format) metadata.push(["Format", file.format]);
    if (file?.size_bytes) metadata.push(["Size", mb(file.size_bytes)]);
    if (file?.bitrate_kbps) metadata.push(["Bitrate", `${file.bitrate_kbps} kbps`]);
    if (it.current) metadata.push(["Peer", it.current.username]);
    const progress = progressText(it);
    if (progress) metadata.push(["Progress", progress]);
    el.replaceChildren(
      railSection(
        "Selected",
        close,
        h("div", { class: "flex items-start" }, h("div", { class: "min-w-0" }, h("div", { class: "cat" }, `PV-${String(it.request_id).padStart(4, "0")}`), h("div", { class: "title" }, it.title ?? "…"), h("div", { class: "sub" }, it.artist ?? ""))),
        h("div", { class: "my-3" }, state(LABEL[it.state] ?? it.state, TONE[it.state] ?? "idle")),
        kv(metadata),
        h(
          "div",
          { class: "mt-4 flex flex-wrap gap-2" },
          running && it.source === "slskd" && act("Next peer", () => api("POST", `/api/downloads/${id}/next-peer`), "Trying the next peer."),
          running &&
            button("Drop", async () => {
              if (!(await confirm(`Drop “${it.title ?? "this download"}”? The running transfer is cancelled.`, "Drop"))) return;
              try {
                await api("POST", `/api/requests/${it.request_id}/drop`);
                toast("Dropped.");
                void showDetail(el, id);
              } catch (e) {
                toast(e instanceof ApiError ? e.message : "Can't reach Post-Vinyl.", "err");
              }
            }, "danger"),
          ended && act("Request again", () => api("POST", `/api/requests/${it.request_id}/re-request`), "Requested again.", "primary"),
        ),
      ),
      d.attempts.length > 0 ? railSection(
        `Attempts · ${d.attempts.length}`,
        ...d.attempts.map((a) =>
          h(
            "div",
            { class: "mb-2" },
            h("div", { class: "flex items-baseline gap-2" }, h("span", { class: "font-mono" }, a.username), h("span", { class: a.outcome ? "text-muted" : "text-live" }, a.outcome ? a.outcome.replace(/([A-Z])/g, " $1").replaceAll("_", " ").toLowerCase() : "running")),
            h("div", { class: "sub font-mono", title: a.filename }, a.filename.split(/[\\/]/).slice(-2).join("/")),
          ),
        ),
      ) : "",
    );
  } catch (e) {
    el.replaceChildren(h("div", { role: "alert", class: "alert alert-error mb-4" }, e instanceof ApiError ? e.message : "Can't reach Post-Vinyl."));
  }
}

function queueRail(me: Me): HTMLElement {
  const holder = h("div");
  const draw = (paused: boolean | null) => {
    const btn = button(paused ? "Resume queue" : "Pause queue", async () => {
      // shown to everyone, refused for non-admins (user, 2026-10-30)
      if (!me.is_admin) return toast("Admins only.", "err");
      try {
        const r = await api<Schemas["QueueState"]>("POST", `/api/admin/queue/${paused ? "resume" : "pause"}`);
        toast(r.paused ? "Queue paused. Running downloads carry on." : "Queue resumed. Waiting requests start within a minute.");
        draw(r.paused);
      } catch (e) {
        toast(e instanceof ApiError ? e.message : "Can't reach Post-Vinyl.", "err");
      }
    });
    holder.replaceChildren(
      railSection("Queue", paused === null ? "" : h("div", { class: "mb-3" }, paused ? state("Paused", "wait") : state("Running", "ok")), btn),
    );
  };
  draw(null);
  if (me.is_admin) void api<Schemas["QueueState"]>("GET", "/api/admin/queue").then((r) => draw(r.paused), () => {});
  return holder;
}

export function activeDownloads(): HTMLElement {
  const panel = h("section", { class: "mb-4", hidden: true, "aria-label": "Active downloads" });
  let previous = "";
  const refresh = async () => {
    try {
      const pages = await Promise.all(["downloading", "importing", "queued"].map((status) =>
        api<Schemas["QueuePage"]>("GET", `/api/downloads?state=${status}&page_size=5`)));
      const active = pages.flatMap((page) => page.items).sort((a, b) => b.id - a.id).slice(0, 5);
      const signature = JSON.stringify(active);
      if (signature !== previous) {
        previous = signature;
        panel.hidden = !active.length;
        panel.replaceChildren(h("h2", { class: "rail-title" }, "Active downloads"),
          ...active.map((item) => h("a", {
            class: "flex items-center justify-between gap-3 border-b border-line py-2",
            href: `#/files?view=downloads&state=all&id=${item.id}`,
          }, h("span", { class: "min-w-0 truncate" }, item.title ?? `Request ${item.request_id}`,
            item.artist ? h("span", { class: "text-muted" }, ` · ${item.artist}`) : ""),
          state(LABEL[item.state], TONE[item.state]))));
      }
    } catch {
      // The next poll retries; the full downloads view reports errors.
    }
    if (panel.isConnected) setTimeout(() => void refresh(), WATCH_MS);
  };
  void refresh();
  return panel;
}

/** Toast each of the user's downloads as it starts, on any tab, while `owner` is on the page. */
export function watchDownloads(owner: HTMLElement): void {
  let seen: Set<number> | null = null; // null: the first look only notes what's already running
  const look = async () => {
    try {
      const { items } = await api<Schemas["QueuePage"]>("GET", "/api/downloads?state=downloading&page_size=25");
      if (seen) for (const it of items) if (!seen.has(it.id)) toast(`Downloading ${it.title ?? "a song"}${it.artist ? ` by ${it.artist}` : ""}.`);
      seen = new Set(items.map((it) => it.id));
    } catch {
      // the next look tries again; the Downloads tab reports failures
    }
    if (owner.isConnected) setTimeout(() => void look(), WATCH_MS);
  };
  setTimeout(() => void look(), 0);
}
