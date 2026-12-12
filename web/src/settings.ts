// Settings tab (#125): every field drawn from GET /api/settings/schema, so the
// page can't drift from the code. "Personal" applies at once; "Install" (admins)
// is written to the config file and applies at the next restart. The
// ListenBrainz token sits in the rail. Install settings are shown to
// everyone and refused for non-admins (user, 2026-10-30).
import { ApiError, api, type Schemas } from "./api";
import { h } from "./dom";
import { button, confirm, filters, loadPageSize, pageHead, railSection, setting, slider, state, toast } from "./ui";

type Field = Schemas["SchemaField"];
type Me = Schemas["Me"];
type Values = Record<string, unknown>;
type Sources = { order: string[]; off: string[] };

const NAMES: Record<string, string> = {
  musicbrainz: "MusicBrainz",
  deezer: "Deezer",
  listenbrainz: "ListenBrainz",
  slskd: "Soulseek",
  soundcloud: "SoundCloud",
  jiosaavn: "JioSaavn",
  postradio: "Postradio",
  yandex: "Yandex Music",
  "": "All",
  cancelled: "Dropped",
  completed: "Done",
  downloading: "Downloading",
  failed: "Failed",
  queued: "Queued",
};
const nice = (v: string) => NAMES[v] ?? v;
const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : "Can't reach Post-Vinyl.", "err");

/** "slskd.peer_ban_days" → "Peer ban days" */
const label = (key: string) => {
  const s = key.split(".").pop()!.replaceAll("_", " ");
  return s[0].toUpperCase() + s.slice(1);
};

export function settingsPage(me: Me): HTMLElement {
  const which = new URLSearchParams(location.hash.split("?")[1] ?? "").get("of") === "server" ? "server" : "personal";
  const body = h("div", {}, h("p", { class: "text-muted", role: "status" }, "Loading…"));
  const head = pageHead(
    "Settings",
    filters("Whose settings", [["personal", "Personal"], ["server", "Server-wide"]], which, (v) => (location.hash = `#/settings?of=${v}`)),
  );
  void draw(body, which, me);
  return h("div", {}, h("div", { class: "center-main" }, head, body), h("aside", { class: "side-rail rail" }, listenBrainzRail()));
}

async function draw(body: HTMLElement, which: "personal" | "server", me: Me): Promise<void> {
  if (which === "server" && !me.is_admin) {
    body.replaceChildren(h("div", { role: "alert", class: "alert alert-warning" }, "Admins only."));
    return;
  }
  try {
    const schema = await api<Schemas["Schema"]>("GET", "/api/settings/schema");
    const fields = which === "personal" ? schema.user : schema.install;
    let values: Values;
    let pending: string[] = [];
    if (which === "personal") values = await api<Values>("GET", "/api/me/settings");
    else ({ values, restart_pending: pending } = await api<Schemas["InstallView"]>("GET", "/api/admin/settings"));
    const changes: Values = {};
    const save = button("Save", async () => {
      save.disabled = true;
      try {
        await api("PUT", which === "personal" ? "/api/me/settings" : "/api/admin/settings", { changes } satisfies Schemas["Changes"]);
        toast(which === "personal" ? "Saved. In use now." : "Saved to the config file. In use after the next restart.");
        if (which === "personal") await loadPageSize();
        void draw(body, which, me);
      } catch (e) {
        fail(e); // 422 names the first value that doesn't fit; nothing is stored
        save.disabled = false;
      }
    }, "primary");
    const reset = button("Undo changes", () => void draw(body, which, me));
    const changed = (key: string, v: unknown) => {
      if (JSON.stringify(v) === JSON.stringify(values[key])) delete changes[key];
      else changes[key] = v;
      const n = Object.keys(changes).length;
      save.textContent = n ? `Save ${n} ${n === 1 ? "change" : "changes"}` : "Save";
      save.disabled = reset.disabled = n === 0;
    };
    save.disabled = reset.disabled = true;

    const sections = new Map<string, HTMLElement[]>();
    for (const f of fields) {
      if (which === "server" && f.key === "sources.download") {
        const el = setting("Download", "Choose which downloaders the server offers and their default order.", downloadProviders(), false, true);
        sections.set(f.section, [...(sections.get(f.section) ?? []), el]);
        continue;
      }
      let personalOrder = Promise.resolve();
      const control = controlFor(f, values[f.key], (v) => {
        if (which === "personal" && f.key === "sources.download") {
          personalOrder = personalOrder.then(async () => {
            await api("PUT", "/api/me/settings", { changes: { [f.key]: v } });
          }).catch(fail);
          return;
        }
        changed(f.key, v);
      });
      const note = pending.includes(f.key) ? h("div", { class: "mt-1" }, state("Changed, waiting for a restart", "wait")) : "";
      const el = setting(label(f.key), f.help, h("div", {}, control, note), which === "server" && f.applies === "restart", f.section === "sources");
      sections.set(f.section, [...(sections.get(f.section) ?? []), el]);
    }
    body.replaceChildren(
      which === "server" ? h("p", { class: "mb-4 text-muted" }, "Written to the config file (comments kept, a backup made next to it); the running app picks them up at the next restart.") : "",
      ...[...sections].map(([name, els]) => h("section", { class: "mb-8" }, h("h2", { class: "rail-title" }, label(name)), ...els)),
      h("div", { class: "sticky bottom-0 flex justify-end gap-2 border-t border-line bg-base-100 py-3" }, reset, save),
    );
  } catch (e) {
    body.replaceChildren(h("div", { role: "alert", class: "alert alert-error" }, e instanceof ApiError ? e.message : "Can't reach Post-Vinyl."));
  }
}

function controlFor(f: Field, value: unknown, onChange: (v: unknown) => void): HTMLElement {
  if (!f.editable) return h("div", { class: "font-mono text-muted", title: "Matches the Docker mounts: change it there" }, String(value ?? ""));
  if (f.type === "int") return slider(label(f.key), Number(value), f.min ?? 0, f.max ?? 100, f.step ?? 1, onChange);
  if (f.type === "bool") {
    const box = h("input", { type: "checkbox", class: "toggle toggle-sm toggle-accent", checked: value === true, "aria-label": label(f.key) });
    box.addEventListener("change", () => onChange(box.checked));
    return box;
  }
  if (f.type === "choice") {
    const sel = h("select", { class: "select select-sm w-full", "aria-label": label(f.key) }, ...f.choices.map((c) => h("option", { value: c, selected: c === value }, nice(c))));
    sel.addEventListener("change", () => onChange(sel.value));
    return sel;
  }
  if (f.type === "sources") return orderList(f.key, (value as Sources).order, f.choices, (value as Sources).off, (order, on) => onChange({ order, off: order.filter((c) => !on.has(c)) }));
  if (f.type === "ordered_list") {
    // the install's list: which are used, in order; unused choices go last
    const used = (value as string[]) ?? [];
    const all = [...used, ...f.choices.filter((c) => !used.includes(c))];
    return orderList(f.key, all, f.choices, f.choices.filter((c) => !used.includes(c)), (order, on) => onChange(order.filter((c) => on.has(c))));
  }
  const input = h("input", { class: "input input-sm w-full", value: String(value ?? ""), "aria-label": label(f.key) });
  input.addEventListener("input", () => onChange(input.value));
  return input;
}

/** Sources in the order they're tried, moved with ↑/↓ (keyboard-friendly, no
 *  dragging), each switched on or off. */
function orderList(key: string, order: string[], choices: string[], off: string[], onChange: (order: string[], on: Set<string>) => void, action?: (id: string) => HTMLElement): HTMLElement {
  const items = [...order, ...choices.filter((c) => !order.includes(c))];
  const on = new Set(items.filter((c) => !off.includes(c)));
  const list = h("ol", { class: "flex flex-col gap-1", "aria-label": label(key) });
  const draw = () => {
    list.replaceChildren(
      ...items.map((c, i) => {
        const toggle = h("input", { type: "checkbox", class: "toggle toggle-xs toggle-accent", checked: on.has(c), "aria-label": `Use ${nice(c)}` });
        toggle.addEventListener("change", () => {
          toggle.checked ? on.add(c) : on.delete(c);
          onChange([...items], on);
          draw();
        });
        const move = (d: number) => () => {
          [items[i], items[i + d]] = [items[i + d], items[i]];
          onChange([...items], on);
          draw();
        };
        return h(
          "li",
          { class: `flex h-9 items-center gap-2 rounded-[3px] border border-line bg-base-200 px-2 ${on.has(c) ? "" : "text-muted"}` },
          h("span", { class: "w-4 font-mono text-xs text-muted" }, String(i + 1)),
          h("span", { class: "flex-1" }, nice(c)),
          h("button", { type: "button", class: "icon-btn size-7", "aria-label": `Move ${nice(c)} up`, disabled: i === 0, onclick: move(-1) }, "↑"),
          h("button", { type: "button", class: "icon-btn size-7", "aria-label": `Move ${nice(c)} down`, disabled: i === items.length - 1, onclick: move(1) }, "↓"),
          toggle,
          action ? action(c) : "",
        );
      }),
    );
  };
  draw();
  return list;
}

// ── the rail: the user's ListenBrainz token ─────────────────────────────

function listenBrainzRail(): HTMLElement {
  const holder = h("div");
  const drawRail = (c: Schemas["CredentialsView"] | null) => {
    const input = h("input", { class: "input input-sm w-full", type: "password", autocomplete: "off", placeholder: "Paste your token", "aria-label": "ListenBrainz token" });
    const put = async (token: string | null, done: string) => {
      try {
        const r = await api<Schemas["CredentialsView"]>("PUT", "/api/me/credentials", { listenbrainz_token: token } satisfies Schemas["Credentials"]);
        toast(r.navidrome_linked === false ? `${done} Navidrome wasn't updated, so its scrobbling didn't change.` : done);
        drawRail(r);
      } catch (e) {
        // 422 ListenBrainz says the token is wrong; 503 it can't check (the old one stays); 409 it's off
        fail(e);
      }
    };
    const form = h(
      "form",
      {
        class: "mt-3 flex flex-col gap-2",
        onsubmit: (e: Event) => {
          e.preventDefault();
          if (input.value.trim()) void put(input.value.trim(), "Token checked with ListenBrainz and stored.");
        },
      },
      input,
      h("button", { type: "submit", class: "btn btn-sm btn-primary" }, c?.listenbrainz ? "Replace token" : "Save token"),
    );
    holder.replaceChildren(
      railSection(
        "ListenBrainz",
        c === null
          ? h("p", { class: "text-muted" }, "Loading…")
          : c.listenbrainz
            ? state(c.listenbrainz_user ? `Token stored for ${c.listenbrainz_user}` : "Token stored", "ok")
            : h("p", { class: "text-muted" }, "No token. With one, renames and tagging can ask ListenBrainz first."),
        form,
        c?.listenbrainz && h("button", { type: "button", class: "btn btn-ghost btn-xs mt-2 w-full text-muted", onclick: () => void put(null, "Token removed.") }, "Remove token"),
        h("p", { class: "mt-3 text-xs text-muted" }, "Stored encrypted and never shown again; Post-Vinyl checks it with ListenBrainz before keeping it, and passes it to your Navidrome account for scrobbling."),
      ),
    );
  };
  drawRail(null);
  void api<Schemas["CredentialsView"]>("GET", "/api/me/credentials").then(drawRail, () => drawRail({ listenbrainz: false }));
  return holder;
}

type Provider = Schemas["ProviderSettings"];

function downloadProviders(): HTMLElement {
  const list = h("div", {}, h("p", { role: "status" }, "Loading…"));
  let selected = "";
  const endpoint = "/api/admin/download-providers";
  let providers: Provider[] = [];
  let saved = new Set<string>();
  let pendingOrder = Promise.resolve();

  function render(): void {
    const order = providers.map((p) => p.id);
    const editor = h("aside", { class: "min-w-0 rounded border border-line bg-base-200 p-4", hidden: true, "aria-label": "Downloader settings" });
    const priorities = orderList("sources.download", order, order,
      providers.filter((p) => !p.enabled).map((p) => p.id),
      (ids, enabled) => {
        const byId = new Map(providers.map((p) => [p.id, p]));
        providers = ids.map((id) => {
          const provider = byId.get(id)!;
          provider.enabled = enabled.has(id);
          return provider;
        });
        const order = ids.filter((id) => saved.has(id));
        if (order.length !== saved.size) return;
        const off = order.filter((id) => !enabled.has(id));
        pendingOrder = pendingOrder.then(async () => {
          await api("PUT", `${endpoint}/order`, { order, off });
        }).catch(fail);
      },
      (id) => h("button", {
        type: "button", class: "icon-btn size-7", "aria-label": `Settings for ${nice(id)}`,
        "aria-expanded": selected === id ? "true" : "false",
        onclick: () => { selected = selected === id ? "" : id; drawEditor(); },
      }, "…"));

    function drawEditor(): void {
      const provider = providers.find((p) => p.id === selected);
      priorities.querySelectorAll<HTMLButtonElement>("[aria-expanded]").forEach((btn, i) => {
        btn.setAttribute("aria-expanded", providers[i]?.id === selected ? "true" : "false");
      });
      editor.hidden = !provider;
      if (!provider) {
        editor.replaceChildren();
        return;
      }
      const close = button("Close", () => { selected = ""; drawEditor(); });
      const heading = h("div", { class: "mb-3 flex items-center justify-between gap-2" },
        h("h3", { class: "font-semibold" }, nice(provider.id)), close);
      if (provider.id === "slskd") {
        editor.replaceChildren(heading, h("p", { class: "text-muted" }, "Connection and transfer options are under slskd in Server-wide settings."));
        return;
      }
      const remove = button("Delete downloader", async () => {
        if (!await confirm(`Remove ${nice(provider.id)} from the downloader list?`, "Delete downloader")) return;
        drafts.delete(provider.id);
        providers = providers.filter((p) => p.id !== provider.id);
        selected = "";
        render();
      });
      if (provider.id === "yandex") {
        const token = h("input", { class: "input input-sm w-full", type: "password", autocomplete: "off", value: String(provider.config?.token ?? "") });
        const bitrate = h("input", { class: "input input-sm w-full", type: "number", min: "1", step: "1", placeholder: "Best available", value: String(provider.config?.max_bitrate_kbps ?? "") });
        token.addEventListener("input", () => {
          provider.config = { ...provider.config, token: token.value.trim() };
        });
        bitrate.addEventListener("input", () => {
          provider.config = { ...provider.config, max_bitrate_kbps: bitrate.value ? Number(bitrate.value) : null };
        });
        editor.replaceChildren(heading,
          h("div", { class: "mb-4 grid gap-3" },
            h("label", {}, "Yandex OAuth token", token,
              h("span", { class: "text-xs text-muted" }, "Higher-quality downloads require a token from a Yandex Plus account.")),
            h("label", {}, "Maximum bitrate (kbps)", bitrate,
              h("span", { class: "text-xs text-muted" }, "Leave blank for the best available quality."))),
          remove);
        return;
      }
      const config = h("textarea", { class: "textarea w-full font-mono", rows: "5" });
      config.value = drafts.get(provider.id) ?? JSON.stringify(provider.config ?? {}, null, 2);
      config.addEventListener("input", () => drafts.set(provider.id, config.value));
      editor.replaceChildren(heading, h("label", { class: "mb-4" }, "Configuration (JSON)", config), remove);
    }
    const add = button("Add downloader", () => {
      const box = h("div", { class: "modal-box bg-base-200 border border-line" });
      const dialog = h("dialog", { class: "modal", "aria-label": "Add downloader" }, box);
      dialog.addEventListener("close", () => dialog.remove(), { once: true });
      const cancel = button("Cancel", () => dialog.close());
      const finish = (provider: Provider) => {
        providers.push(provider);
        selected = provider.id;
        dialog.close();
        render();
      };
      const yandex = button("Yandex Music", () => {
        const token = h("input", { type: "password", class: "input w-full", autocomplete: "off" });
        const addToken = button("Add with token", () => {
          if (!token.value.trim()) { token.focus(); return; }
          finish({ id: "yandex", enabled: true, config: { token: token.value.trim(), max_bitrate_kbps: null } });
        }, "primary");
        const skip = button("Skip token", () => finish({ id: "yandex", enabled: true, config: { token: "", max_bitrate_kbps: null } }));
        box.replaceChildren(h("h3", { class: "mb-3 font-semibold" }, "Add Yandex Music"),
          h("label", {}, "Yandex OAuth token", token),
          h("p", { class: "mt-2 text-sm text-muted" }, "Higher-quality downloads require a token from a Yandex Plus account. Without a token, Post-Vinyl uses full tracks available anonymously."),
          h("div", { class: "modal-action flex-wrap" }, cancel, skip, addToken));
        token.focus();
      });
      yandex.disabled = providers.some((p) => p.id === "yandex");
      const mornye = button("Mornye downloader", () => {
        const id = h("input", { class: "input w-full", type: "text" });
        const install = button("Add", () => {
          const value = id.value.trim();
          if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value) || value === "yandex" || providers.some((p) => p.id === value)) {
            toast("Enter a unique installed Mornye extension ID.", "err");
            id.focus();
            return;
          }
          finish({ id: value, enabled: true, config: {} });
        }, "primary");
        box.replaceChildren(h("h3", { class: "mb-3 font-semibold" }, "Add Mornye downloader"),
          h("label", {}, "Installed extension ID", id), h("div", { class: "modal-action" }, cancel, install));
        id.focus();
      });
      box.replaceChildren(h("h3", { class: "mb-3 font-semibold" }, "Add downloader"),
        h("div", { class: "flex flex-wrap gap-2" }, yandex, mornye),
        h("div", { class: "modal-action" }, cancel));
      document.body.append(dialog);
      dialog.showModal();
    });

    const save = button("Save configuration", async () => {
      save.disabled = true;
      add.disabled = true;
      try {
        await pendingOrder;
        const body = providers.map((p) => {
          const raw = drafts.get(p.id);
          if (raw === undefined) return p;
          const config: unknown = JSON.parse(raw);
          if (!config || typeof config !== "object" || Array.isArray(config)
            || Object.values(config).some((value) => value !== null && !["string", "number", "boolean"].includes(typeof value))) {
            throw new SyntaxError(p.id);
          }
          return { ...p, config: config as NonNullable<Provider["config"]> };
        });
        await api("PUT", endpoint, { providers: body });
        saved = new Set(body.map((p) => p.id));
        toast("Download configuration saved.");
      } catch (e) {
        if (e instanceof SyntaxError) toast("Use a JSON object with text, number, boolean, or null values.", "err");
        else fail(e);
      } finally {
        save.disabled = false;
        add.disabled = false;
      }
    }, "primary");
    drawEditor();
    list.replaceChildren(
      h("div", { class: "grid items-start gap-4 md:grid-cols-2" }, priorities, editor),
      h("div", { class: "mt-3 flex flex-wrap gap-2" }, add, save),
    );
  }

  const drafts = new Map<string, string>();
  void api<Schemas["ProviderList"]>("GET", endpoint).then((data) => {
    providers = data.providers;
    saved = new Set(providers.map((p) => p.id));
    render();
  }).catch((e) => {
    fail(e);
    list.replaceChildren(h("p", { role: "alert" }, "Could not load download providers."));
  });
  return list;
}
