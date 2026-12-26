import path from "node:path";
import fs from "node:fs/promises";
import type { Request, Response, Router } from "express";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";

type KopiaSession = {
  cookieHeader: string;
  csrfToken: string;
  expiresAt: number;
};

type KopiaConfig = {
  baseUrl: string;
  user: string;
  pass: string;
};

type SessionKey = string;
const sessionCache = new Map<SessionKey, KopiaSession>();
const refreshPromises = new Map<SessionKey, Promise<KopiaSession>>();
function sessionKey(cfg: KopiaConfig & { repoId?: string }): SessionKey {
  return cfg.repoId ? `repo:${cfg.repoId}` : `${cfg.baseUrl}|${cfg.user}`;
}

function extractCookies(res: globalThis.Response): string[] {
  const headersWithGetSetCookie = res.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const rawList =
    typeof headersWithGetSetCookie.getSetCookie === "function"
      ? headersWithGetSetCookie.getSetCookie()
      : [];
  return rawList
    .map((line) => line.split(";", 1)[0]?.trim())
    .filter((pair): pair is string => Boolean(pair));
}

async function fetchKopiaSession(
  cfg: KopiaConfig,
  ctx: PluginContext,
): Promise<KopiaSession> {
  const basic = Buffer.from(`${cfg.user}:${cfg.pass}`).toString("base64");
  const res = await ctx.fetch(`${cfg.baseUrl}/`, {
    headers: { Authorization: `Basic ${basic}` },
  });
  if (!res.ok) {
    throw new Error(`Kopia session bootstrap failed: HTTP ${res.status}`);
  }

  const html = await res.text();
  const csrfMatch = html.match(
    /<meta\s+name="kopia-csrf-token"\s+content="([^"]+)"/i,
  );
  if (!csrfMatch?.[1]) {
    throw new Error("Kopia CSRF meta tag missing from /");
  }

  const cookies = extractCookies(res);
  if (cookies.length === 0) {
    throw new Error("Kopia Set-Cookie headers missing from /");
  }

  return {
    cookieHeader: cookies.join("; "),
    csrfToken: csrfMatch[1],
    expiresAt: Date.now() + 40_000,
  };
}

const SNAPSHOT_CACHE_TTL_MS = 15_000;
const snapshotCache = new Map<
  string,
  { expiresAt: number; payload: { snapshots: Array<Record<string, unknown>> } }
>();
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

async function getSession(
  cfg: KopiaConfig & { repoId?: string },
  ctx: PluginContext,
  forceRefresh = false,
): Promise<KopiaSession> {
  const key = sessionKey(cfg);
  const cached = sessionCache.get(key);
  if (!forceRefresh && cached && Date.now() < cached.expiresAt) return cached;
  let inflight = refreshPromises.get(key);
  if (!inflight) {
    inflight = fetchKopiaSession(cfg, ctx).finally(() =>
      refreshPromises.delete(key),
    );
    refreshPromises.set(key, inflight);
  }
  const next = await inflight;
  sessionCache.set(key, next);
  return next;
}

async function kopiaApi<T>(
  cfg: KopiaConfig,
  path: string,
  init: RequestInit = {},
  ctx: PluginContext,
): Promise<T> {
  let session = await getSession(cfg, ctx as PluginContext, false);

  const send = (s: KopiaSession) => {
    const headers = new Headers(init.headers);
    headers.set(
      "Authorization",
      `Basic ${Buffer.from(`${cfg.user}:${cfg.pass}`).toString("base64")}`,
    );
    headers.set("Cookie", s.cookieHeader);
    headers.set("X-Kopia-Csrf-Token", s.csrfToken);
    const headerRecord: Record<string, string> = {};
    headers.forEach((value, key) => {
      headerRecord[key] = value;
    });
    const { redirect: rawRedirect, body: rawBody, ...restInit } = init;
    const redirect: "error" | "manual" | undefined =
      rawRedirect === "error" || rawRedirect === "manual"
        ? rawRedirect
        : undefined;
    let body: string | undefined;
    if (typeof rawBody === "string") {
      body = rawBody;
    } else if (rawBody instanceof ArrayBuffer) {
      body = Buffer.from(rawBody).toString("utf8");
    } else if (ArrayBuffer.isView(rawBody)) {
      body = Buffer.from(
        rawBody.buffer,
        rawBody.byteOffset,
        rawBody.byteLength,
      ).toString("utf8");
    }
    return ctx.fetch(`${cfg.baseUrl}${path}`, {
      ...restInit,
      ...(redirect ? { redirect } : {}),
      ...(body !== undefined ? { body } : {}),
      headers: headerRecord,
    });
  };

  let res = await send(session);
  if (res.status === 401 || res.status === 403) {
    session = await getSession(cfg, ctx as PluginContext, true);
    res = await send(session);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `Kopia API ${path} failed: HTTP ${res.status} ${body.slice(0, 200)}`,
    );
  }

  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

export function registerRoutes(router: Router, ctx: PluginContext): void {
  router.use(ctx.rbac.require("use") as never);

  // The B2 mirror is view-only.
  router.use((req: Request, res: Response, next) => {
    if (req.query?.repo === "b2" && req.method !== "GET") {
      return res.status(403).json({ error: "The B2 mirror is read-only" });
    }
    next();
  });

  type RepoSlotConfig = {
    id: string;
    label: string;
    baseUrl: string;
    user: string;
    pass: string;
    enabled: boolean;
    source: "file" | "ui-json" | "ui-slot" | "env";
  };

  const loadReposFromFile = async (
    filePath?: string,
  ): Promise<RepoSlotConfig[]> => {
    const trimmed = (filePath || "").trim();
    if (!trimmed) return [];
    const resolved = path.resolve(trimmed);
    const raw = await fs.readFile(resolved, "utf8");
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.repos)
        ? parsed.repos
        : [];
    return list
      .filter((r: any) => r && r.id)
      .map((r: any, idx: number) => ({
        id: String(r.id),
        label: String(r.label || r.id || `repo-${idx + 1}`),
        baseUrl: String(r.url || r.baseUrl || "").replace(/\/+$/, ""),
        user: String(r.user || ""),
        pass: String(r.pass || r.password || ""),
        enabled: r.enabled !== false,
        source: "file" as const,
      }));
  };

  const resolveAllRepos = async (): Promise<RepoSlotConfig[]> => {
    const byId = new Map<string, RepoSlotConfig>();

    for (const slot of ["1", "2", "3"] as const) {
      const defaultLabel = slot === "1" ? "local" : slot === "2" ? "b2" : "s3";
      const label = (
        (await ctx.settings.get<string>(`kopiaRepo${slot}Label`)) ||
        defaultLabel
      ).trim();
      const url = (
        (await ctx.settings.get<string>(`kopiaRepo${slot}Url`)) || ""
      )
        .trim()
        .replace(/\/+$/, "");
      const user = (
        (await ctx.settings.get<string>(`kopiaRepo${slot}User`)) || ""
      ).trim();
      const pass = (
        (await ctx.settings.get<string>(`kopiaRepo${slot}Pass`)) || ""
      ).trim();
      const envUrl =
        slot === "1"
          ? (process.env.KOPIA_API_URL || "").trim()
          : slot === "2"
            ? (process.env.KOPIA_B2_API_URL || "").trim()
            : (process.env.KOPIA_REPO3_API_URL || "").trim();
      const envPass = (
        process.env.KOPIA_API_PASS ||
        process.env.KOPIA_SERVER_PASSWORD ||
        ""
      ).trim();

      const finalUrl = url || envUrl;
      const finalPass = pass || envPass;
      if (finalUrl || finalPass || slot !== "3") {
        byId.set(slot, {
          id: slot,
          label,
          baseUrl: finalUrl,
          user: user || (slot === "1" ? process.env.KOPIA_API_USER || "" : ""),
          pass: finalPass,
          enabled: Boolean(finalUrl),
          source: url || user || pass ? "ui-slot" : "env",
        });
      }
    }

    const rawJson = (
      (await ctx.settings.get<string>("kopiaReposJson")) || ""
    ).trim();
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed)) {
          for (const [i, r] of parsed.entries()) {
            if (!r || !r.id) continue;
            const id = String(r.id);
            byId.set(id, {
              id,
              label: String(r.label || id || `repo-${i + 1}`),
              baseUrl: String(r.url || r.baseUrl || "").replace(/\/+$/, ""),
              user: String(r.user || ""),
              pass: String(r.pass || r.password || ""),
              enabled: r.enabled !== false,
              source: "ui-json",
            });
          }
        }
      } catch {
        // Ignore malformed JSON until fixed in Settings
      }
    }

    const cfgFile = (
      (await ctx.settings.get<string>("kopiaReposConfigFile")) ||
      process.env.KOPIA_REPOS_CONFIG_FILE ||
      ""
    ).trim();
    if (cfgFile) {
      const fileRepos = await loadReposFromFile(cfgFile);
      for (const r of fileRepos) {
        const prev = byId.get(r.id);
        byId.set(r.id, {
          id: r.id,
          label: r.label || prev?.label || r.id,
          baseUrl: r.baseUrl || prev?.baseUrl || "",
          user: r.user || prev?.user || "",
          pass: r.pass || prev?.pass || "",
          enabled: r.enabled,
          source: "file",
        });
      }
    }

    return Array.from(byId.values());
  };

  const getKopiaConfig = async (req: Request): Promise<KopiaConfig> => {
    const rawRepo = String(req.query?.repo ?? "1").toLowerCase();
    const lookupId = rawRepo === "b2" ? "2" : rawRepo;
    const repos = await resolveAllRepos();
    const slot = repos.find((r) => r.id === lookupId) || repos[0];
    if (!slot || !slot.baseUrl) {
      throw new Error(`Repository "${lookupId}" is not configured`);
    }
    if (!slot.pass) {
      throw new Error(`Repository "${slot.id}" password is not configured`);
    }
    return { baseUrl: slot.baseUrl, user: slot.user, pass: slot.pass };
  };

  router.get("/repos", async (_req: Request, res: Response) => {
    try {
      const repos = await resolveAllRepos();
      res.json({
        repos: repos.map(({ id, label, baseUrl, enabled, source }) => ({
          id,
          label,
          configured: Boolean(baseUrl),
          enabled,
          source,
        })),
      });
    } catch (err: any) {
      res
        .status(500)
        .json({ error: err?.message || "Failed to load repositories" });
    }
  });

  router.get("/status", async (req: Request, res: Response) => {
    try {
      const cfg = await getKopiaConfig(req);
      const status = await kopiaApi<Record<string, unknown>>(
        cfg,
        "/api/v1/repo/status",
        {},
        ctx,
      );
      res.json({ connected: true, status });
    } catch (err: any) {
      res.status(500).json({
        connected: false,
        error: err?.message || "Failed to read Kopia status",
      });
    }
  });

  const normalizeSnapshot = (
    snap: Record<string, any>,
    fallbackSrc?: { host?: string; userName?: string; path?: string },
  ) => {
    const src =
      (snap.source && typeof snap.source === "object"
        ? snap.source
        : fallbackSrc) || {};
    const rootEntry =
      snap.rootEntry && typeof snap.rootEntry === "object"
        ? snap.rootEntry
        : {};
    const summ =
      (snap.summary && typeof snap.summary === "object"
        ? snap.summary
        : null) ||
      (rootEntry.summ && typeof rootEntry.summ === "object"
        ? rootEntry.summ
        : {});
    const rootId = String(
      snap.rootID || snap.rootObjectId || snap.root || rootEntry.obj || "",
    );
    const bytes =
      Number(summ.size ?? summ.totalSize ?? snap.stats?.totalSize ?? 0) || 0;
    const files =
      Number(summ.totalFileCount ?? summ.files ?? snap.stats?.fileCount ?? 0) ||
      0;
    const dirs =
      Number(summ.totalDirCount ?? summ.dirs ?? snap.stats?.dirCount ?? 0) || 0;
    return {
      ...snap,
      id: String(snap.id ?? rootId ?? ""),
      rootId,
      path: String(src.path ?? snap.path ?? "/"),
      host: String(src.host ?? snap.host ?? ""),
      userName: String(src.userName ?? snap.userName ?? ""),
      source: {
        host: src.host ?? "",
        userName: src.userName ?? "",
        path: src.path ?? "/",
      },
      bytes,
      files,
      dirs,
      stats: { totalSize: bytes, fileCount: files, dirCount: dirs },
    };
  };

  router.get("/snapshots", async (req: Request, res: Response) => {
    try {
      const cfg = await getKopiaConfig(req);
      const qHost =
        typeof req.query?.host === "string" ? req.query.host.trim() : "";
      const qUser =
        typeof req.query?.userName === "string"
          ? req.query.userName.trim()
          : "";
      const qPath =
        typeof req.query?.path === "string" ? req.query.path.trim() : "";
      const cacheKey = `${cfg.baseUrl}|${qHost}|${qUser}|${qPath}`;
      const hit = snapshotCache.get(cacheKey);
      if (hit && Date.now() < hit.expiresAt) {
        return res.json(hit.payload);
      }
      const srcData = await kopiaApi<{
        sources?: Array<{
          source?: { host?: string; userName?: string; path?: string };
          lastSnapshot?: Record<string, unknown>;
        }>;
      }>(cfg, "/api/v1/sources", {}, ctx).catch(() => ({ sources: [] }));
      const sources = (srcData.sources || [])
        .map((e) => e.source)
        .filter(
          (src): src is { host: string; userName: string; path: string } =>
            Boolean(src && src.host && src.userName && src.path),
        );
      const filteredSources = sources.filter(
        (src) =>
          (!qHost || src.host === qHost) &&
          (!qUser || src.userName === qUser) &&
          (!qPath || src.path === qPath),
      );
      const targets =
        filteredSources.length > 0
          ? filteredSources
          : qHost || qUser || qPath
            ? [{ host: qHost, userName: qUser || cfg.user, path: qPath }]
            : [];
      const seen = new Set<string>();
      const snapshots: Array<Record<string, unknown>> = [];
      for (const src of targets) {
        const params = new URLSearchParams();
        if (src.userName) params.set("userName", src.userName);
        if (src.host) params.set("host", src.host);
        if (src.path) params.set("path", src.path);
        const data = await kopiaApi<
          | { snapshots?: Array<Record<string, unknown>> }
          | Array<Record<string, unknown>>
        >(cfg, `/api/v1/snapshots?${params.toString()}`, {}, ctx).catch(() => ({
          snapshots: [],
        }));
        const list = Array.isArray(data) ? data : data.snapshots || [];
        for (const snap of list) {
          const norm = normalizeSnapshot(snap, src);
          const id = norm.id || JSON.stringify(snap);
          if (!seen.has(id)) {
            seen.add(id);
            snapshots.push(norm);
          }
        }
      }
      if (snapshots.length === 0) {
        for (const entry of srcData.sources || []) {
          if (!entry.lastSnapshot || !entry.source) continue;
          const src = entry.source;
          if (
            (qHost && src.host !== qHost) ||
            (qUser && src.userName !== qUser) ||
            (qPath && src.path !== qPath)
          )
            continue;
          const norm = normalizeSnapshot(entry.lastSnapshot, src);
          const id = norm.id || JSON.stringify(entry.lastSnapshot);
          if (!seen.has(id)) {
            seen.add(id);
            snapshots.push(norm);
          }
        }
      }
      const payload = { snapshots };
      snapshotCache.set(cacheKey, {
        expiresAt: Date.now() + SNAPSHOT_CACHE_TTL_MS,
        payload,
      });
      res.json(payload);
    } catch (err: any) {
      res
        .status(500)
        .json({ error: err?.message || "Failed to list snapshots" });
    }
  });

  router.get("/objects/:objectId", async (req: Request, res: Response) => {
    const objectId = String(req.params.objectId || "").trim();
    if (!objectId)
      return res.status(400).json({ error: "objectId is required" });
    try {
      const cfg = await getKopiaConfig(req);
      const raw = await kopiaApi<Record<string, any>>(
        cfg,
        `/api/v1/objects/${encodeURIComponent(objectId)}`,
        {},
        ctx,
      );
      const entries = Array.isArray(raw?.entries)
        ? raw.entries.map((e: Record<string, any>) => ({
            name: String(e.name ?? ""),
            type:
              e.type === "d" || e.type === "dir" || Boolean(e.dir)
                ? "dir"
                : e.type === "s"
                  ? "s"
                  : "file",
            obj: String(e.obj ?? ""),
            size: Number(e.summ?.size ?? e.size ?? 0) || 0,
            mtime: e.mtime ?? null,
            mode: e.mode ?? null,
          }))
        : [];
      entries.sort((a, b) =>
        a.type === b.type
          ? a.name.localeCompare(b.name)
          : a.type === "dir"
            ? -1
            : 1,
      );
      res.json({ objectId, entries });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "Failed to read object" });
    }
  });

  router.get(
    "/objects/:objectId/download",
    async (req: Request, res: Response) => {
      const objectId = String(req.params.objectId || "").trim();
      const filename = String(req.query?.name || objectId).replace(
        /[^a-zA-Z0-9._-]/g,
        "_",
      );
      if (!objectId)
        return res.status(400).json({ error: "objectId is required" });
      try {
        const cfg = await getKopiaConfig(req);
        const session = await getSession(cfg, ctx);
        const basic = Buffer.from(`${cfg.user}:${cfg.pass}`).toString("base64");
        const cookieVal = (session as any).cookieHeader;
        const csrfVal = (session as any).csrfToken;
        const r = await (ctx?.fetch ?? fetch)(
          `${cfg.baseUrl}/api/v1/objects/${encodeURIComponent(objectId)}`,
          {
            headers: {
              Authorization: `Basic ${basic}`,
              ...(cookieVal ? { Cookie: String(cookieVal) } : {}),
              ...(csrfVal ? { "X-Kopia-Csrf-Token": String(csrfVal) } : {}),
            },
          },
        );
        if (!r.ok)
          return res
            .status(r.status)
            .json({ error: `Kopia object download failed (${r.status})` });
        const lenHeader = Number(r.headers.get("content-length") || 0);
        if (lenHeader > MAX_DOWNLOAD_BYTES) {
          return res
            .status(413)
            .json({ error: `Object exceeds ${MAX_DOWNLOAD_BYTES} byte limit` });
        }
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${filename}"`,
        );
        if (!r.body) {
          const buf = Buffer.from(await r.arrayBuffer());
          return res.send(buf);
        }
        const reader = r.body.getReader();
        let total = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_DOWNLOAD_BYTES) {
              await reader.cancel().catch(() => {});
              if (!res.headersSent)
                res
                  .status(413)
                  .json({ error: "Object stream exceeded size limit" });
              else res.destroy();
              return;
            }
            if (!res.write(Buffer.from(value))) {
              await new Promise<void>((resolve) => res.once("drain", resolve));
            }
          }
          res.end();
        } catch (streamErr) {
          reader.cancel().catch(() => {});
          if (!res.headersSent)
            res.status(502).json({ error: "Stream interrupted" });
          else res.destroy();
        }
      } catch (err: any) {
        res.status(500).json({ error: err?.message || "Download failed" });
      }
    },
  );

  router.post("/snapshot", async (req: Request, res: Response) => {
    const targetPath =
      typeof req.body?.path === "string" ? req.body.path.trim() : "";
    if (!targetPath) {
      return res.status(400).json({ error: "path is required" });
    }
    try {
      const cfg = await getKopiaConfig(req);
      const [host, ...rest] = targetPath.split(":");
      const source =
        rest.length > 0 && host
          ? { host, userName: cfg.user, path: rest.join(":") }
          : { path: targetPath };
      const payload = await kopiaApi<Record<string, unknown>>(
        cfg,
        "/api/v1/snapshots",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(source),
        },
        ctx,
      );
      res.json({ success: true, output: JSON.stringify(payload) });
    } catch (err: any) {
      res.status(500).json({
        error: err?.message || "Snapshot failed",
      });
    }
  });

  router.post("/snapshots/create", async (req: Request, res: Response) => {
    const host = String(req.body?.host || "");
    const userName = String(req.body?.userName || "");
    const path = String(req.body?.path || "");
    // All three are required: an empty filter would snapshot every source.
    if (!host || !userName || !path)
      return res
        .status(400)
        .json({ error: "host, userName and path are required" });
    try {
      const cfg = await getKopiaConfig(req);
      const info = await kopiaApi<{
        localHost?: string;
        localUsername?: string;
      }>(cfg, "/api/v1/sources", {}, ctx);
      if (
        info.localHost &&
        (info.localHost !== host || info.localUsername !== userName)
      ) {
        return res.status(409).json({
          error: `This server can only snapshot ${info.localUsername}@${info.localHost}. Run this one from ${host}.`,
        });
      }
      const qs = new URLSearchParams({ host, userName, path }).toString();
      const out = await kopiaApi<{
        sources?: Record<string, { success?: boolean }>;
      }>(cfg, `/api/v1/sources/upload?${qs}`, { method: "POST" }, ctx);
      if (!Object.values(out.sources ?? {}).some((x) => x.success)) {
        return res
          .status(409)
          .json({ error: "Kopia did not start a snapshot for this path" });
      }
      snapshotCache.clear();
      res.json({ success: true });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || "Snapshot failed" });
    }
  });

  router.get("/policy", async (req: Request, res: Response) => {
    try {
      const cfg = await getKopiaConfig(req);
      const host = String(req.query?.host || "");
      const userName = String(req.query?.userName || "root");
      const targetPath = String(req.query?.path || "/");
      const qs = new URLSearchParams({
        host,
        userName,
        path: targetPath,
      }).toString();
      const data = await kopiaApi<Record<string, unknown>>(
        cfg,
        `/api/v1/policies/resolve?${qs}`,
        {},
        ctx,
      ).catch(async () => {
        const list = await kopiaApi<{
          policies?: Array<Record<string, unknown>>;
        }>(cfg, "/api/v1/policies", {}, ctx);
        return { policies: list?.policies ?? [] };
      });
      res.json(data);
    } catch (err) {
      res.status(200).json({
        error: err instanceof Error ? err.message : String(err),
        retention: {},
        files: {},
        scheduling: {},
        compression: {},
      });
    }
  });
  // Mounts Kopia still lists but can no longer unmount.
  const staleMounts = new Set<string>();

  router.get("/mounts", async (req: Request, res: Response) => {
    try {
      const data = await kopiaApi<{ items?: Array<{ root: string }> }>(
        await getKopiaConfig(req),
        "/api/v1/mounts",
        {},
        ctx,
      );
      const items = data.items ?? [];
      for (const root of staleMounts)
        if (!items.some((m) => m.root === root)) staleMounts.delete(root);
      res.json({ items: items.filter((m) => !staleMounts.has(m.root)) });
    } catch (err) {
      res
        .status(502)
        .json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete("/mounts/:root", async (req: Request, res: Response) => {
    try {
      await kopiaApi(
        await getKopiaConfig(req),
        `/api/v1/mounts/${encodeURIComponent(String(req.params.root))}`,
        { method: "DELETE" },
        ctx,
      );
      res.json({ success: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        /failed to unmount .*Invalid argument|not mounted|not found|already gone|\b404\b/i.test(
          msg,
        )
      ) {
        staleMounts.add(String(req.params.root));
        return res.json({ success: true, stale: true });
      }
      res
        .status(502)
        .json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post("/mounts", async (req: Request, res: Response) => {
    try {
      const cfg = await getKopiaConfig(req);
      const rootId = String(req.body?.rootId || "").trim();
      if (!rootId) return res.status(400).json({ error: "rootId is required" });
      if (staleMounts.has(rootId))
        return res.status(409).json({
          error:
            "This mount is stuck. Restart your Kopia server, then refresh.",
        });
      const mount = await kopiaApi<Record<string, unknown>>(
        cfg,
        "/api/v1/mounts",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ root: rootId }),
        },
        ctx,
      );
      res.json(mount);
    } catch (err) {
      res
        .status(502)
        .json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
