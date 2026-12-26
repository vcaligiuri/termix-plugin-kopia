import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  Fragment,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  Folder,
  FileText,
  HardDrive,
  RefreshCw,
  Shield,
  X,
} from "lucide-react";
import type { TermixApp } from "@termix-ssh/plugin-sdk/frontend";

interface PanelProps {
  isVisible?: boolean;
  app?: TermixApp;
}

interface KopiaSourceId {
  host?: string;
  hostname?: string;
  userName?: string;
  path?: string;
}

interface KopiaSnapshot {
  id?: string;
  source?: KopiaSourceId;
  host?: string;
  hostname?: string;
  userName?: string;
  path?: string;
  root?: { obj?: string; name?: string };
  startTime?: string;
  endTime?: string;
  stats?: { totalSize?: number; fileCount?: number; dirCount?: number };
}

interface KopiaObjectEntry {
  name: string;
  type?: string;
  obj?: string;
  size?: number;
}

interface KopiaPolicy {
  retention?: Record<string, unknown>;
  files?: Record<string, unknown>;
  scheduling?: Record<string, unknown>;
  compression?: Record<string, unknown>;
  errorActions?: Record<string, unknown>;
  policies?: Array<{
    target?: { host?: string; userName?: string; path?: string };
    policy?: KopiaPolicy;
  }>;
}

interface MountRecord {
  path?: string;
  mountPoint?: string;
}

interface TermixHostNode {
  id: string;
  label: string;
  folder: string;
  sshHint: string;
  aliases: string[];
  order: number;
}

const TERMIX_HOST_TREE: TermixHostNode[] = [
  {
    id: "oracle-arm",
    label: "ARM VPS",
    folder: "Oracle",
    sshHint: "root@metalzone-vps-arm",
    aliases: ["metalzone-vps-arm", "vps-arm"],
    order: 0,
  },
  {
    id: "oracle-micro",
    label: "Micro VPS",
    folder: "Oracle",
    sshHint: "root@metalzone-vps",
    aliases: ["metalzone-vps"],
    order: 0.5,
  },
  {
    id: "metalzone",
    label: "Metalzone",
    folder: "Home",
    sshHint: "victor@172.17.0.1",
    aliases: ["metalzone2", "mz2"],
    order: 1,
  },
  {
    id: "p2p",
    label: "P2P",
    folder: "Home",
    sshHint: "user@host-1",
    aliases: ["fedora-p2p"],
    order: 2,
  },
  {
    id: "test",
    label: "Test",
    folder: "Home",
    sshHint: "user@host-2",
    aliases: ["fedora-test", "fedora-apps", "fedora-prod"],
    order: 3,
  },
  {
    id: "desktop",
    label: "Desktop",
    folder: "Home",
    sshHint: "user@desktop",
    aliases: ["victor-desktop"],
    order: 4,
  },
];

const API_BASES = ["/plugin-api/kopia"];

const POLICY_LABELS: Record<string, string> = {
  keepLatest: "Keep latest snapshots",
  keepHourly: "Keep hourly",
  keepDaily: "Keep daily",
  keepWeekly: "Keep weekly",
  keepMonthly: "Keep monthly",
  keepAnnual: "Keep annual",
  keepLatestMin: "Min latest to keep",
  ignoreDotFiles: "Ignore dot files",
  ignoreRules: "Ignore rules",
  readIgnoreRulesFromParent: "Inherit parent ignore rules",
  oneFileSystem: "Stay on one filesystem",
  noParentMetadata: "Skip parent metadata",
  interval: "Snapshot interval",
  manual: "Manual snapshots enabled",
  timeOfDay: "Scheduled times",
  cron: "Cron schedule",
  runMissed: "Run missed snapshots",
  compressorName: "Compression algorithm",
  minSize: "Min file size to compress",
  maxSize: "Max file size to compress",
  onlyCompress: "Only compress matching extensions",
  neverCompress: "Never compress matching extensions",
  ignoreFileErrors: "Ignore file read errors",
  ignoreDirectoryErrors: "Ignore directory read errors",
  ignoreUnknownTypes: "Ignore unknown file types",
};

function humanizeKey(key: string): string {
  if (POLICY_LABELS[key]) return POLICY_LABELS[key];
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/[_-]+/g, " ")
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}

function formatPolicyValue(val: unknown): string {
  if (val === null || val === undefined) return "Not set";
  if (typeof val === "boolean") return val ? "Enabled" : "Disabled";
  if (typeof val === "number") return String(val);
  if (typeof val === "string") return val || "Default";
  if (Array.isArray(val)) {
    if (val.length === 0) return "None";
    return val.map((item) => formatPolicyValue(item)).join(", ");
  }
  if (typeof val === "object") {
    const rec = val as Record<string, unknown>;
    if (typeof rec.hour === "number" && typeof rec.min === "number") {
      const hh = String(rec.hour).padStart(2, "0");
      const mm = String(rec.min).padStart(2, "0");
      return `${hh}:${mm}`;
    }
    const entries = Object.entries(rec);
    if (entries.length === 0) return "Default";
    return entries
      .map(([k, v]) => `${humanizeKey(k)}: ${formatPolicyValue(v)}`)
      .join(" · ");
  }
  return String(val);
}

function summarizeSection(
  obj?: Record<string, unknown>,
): Array<[string, string]> {
  if (!obj || typeof obj !== "object") return [];
  return Object.entries(obj)
    .filter(
      ([, v]) =>
        v !== undefined &&
        v !== null &&
        !(
          typeof v === "object" &&
          !Array.isArray(v) &&
          Object.keys(v as object).length === 0
        ),
    )
    .map(([k, v]) => [humanizeKey(k), formatPolicyValue(v)]);
}

function hostOf(s: KopiaSnapshot): string {
  return (
    s.source?.host || s.source?.hostname || s.host || s.hostname || "unknown"
  );
}

function userOf(s: KopiaSnapshot): string {
  return s.source?.userName || s.userName || "root";
}

function pathOf(s: KopiaSnapshot): string {
  return s.source?.path || s.path || "/";
}

function ownerOf(s: KopiaSnapshot): string {
  return `${userOf(s)}@${hostOf(s)}`;
}

function matchTermixHost(s: KopiaSnapshot): TermixHostNode {
  const rawHost = hostOf(s).toLowerCase();
  const owner = ownerOf(s).toLowerCase();
  const sorted = [...TERMIX_HOST_TREE].sort(
    (a, b) => b.aliases[0].length - a.aliases[0].length,
  );
  const matched = sorted.find((node) =>
    node.aliases.some(
      (alias) => rawHost.includes(alias) || owner.includes(alias),
    ),
  );
  if (matched) return matched;
  return {
    id: `other:${rawHost || owner}`,
    label: rawHost || owner || "Unknown",
    folder: "Other",
    sshHint: owner,
    aliases: [rawHost],
    order: 999,
  };
}

function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

type Repo = "local" | "b2";
let activeRepo: Repo = "local";
const withRepo = (url: string) =>
  `${url}${url.includes("?") ? "&" : "?"}repo=${activeRepo}`;

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  let lastErr: Error | null = null;
  const scoped = withRepo(path);
  for (const base of API_BASES) {
    try {
      const res = await fetch(`${base}${scoped}`, {
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(init?.headers || {}),
        },
        ...init,
      });
      if (res.ok) return (await res.json()) as T;
      const body = await res.text().catch(() => "");
      lastErr = new Error(body || `HTTP ${res.status}`);
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
    }
  }
  throw lastErr || new Error("Unable to reach Kopia plugin API");
}

function KopiaBackupsTab(_props: PanelProps) {
  const [repo, setRepo] = useState<Repo>(activeRepo);
  activeRepo = repo;
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex gap-1 border-b border-[var(--border-color,var(--border,#38273a))] px-3 py-1.5 text-[11px]">
        {(["local", "b2"] as const).map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={repo === r}
            onClick={() => {
              activeRepo = r;
              setRepo(r);
            }}
            className={`border px-3 py-1 ${repo === r ? "border-accent-brand text-accent-brand" : "border-[var(--border-color,var(--border,#463148))]"}`}
          >
            {r === "local" ? "Local" : "S3/B2"}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        <RepoView key={repo} />
      </div>
    </div>
  );
}

function RepoView() {
  const [snapshots, setSnapshots] = useState<KopiaSnapshot[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hostFilter, setHostFilter] = useState<string>("all");
  const [latestOnly, setLatestOnly] = useState<boolean>(true);
  const [groupMode, setGroupMode] = useState<
    "tree" | "dir-tree" | "host-dir" | "dir" | "host-path" | "flat"
  >("dir-tree");
  const [collapsedPaths, setCollapsedPaths] = useState<Record<string, boolean>>(
    {},
  );
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>(
    {},
  );
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [mounts, setMounts] = useState<Record<string, MountRecord>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [policyTarget, setPolicyTarget] = useState<{
    snap: KopiaSnapshot;
    policy: KopiaPolicy;
  } | null>(null);
  const [policyTab, setPolicyTab] = useState<
    "retention" | "files" | "scheduling" | "compression" | "raw"
  >("retention");

  const [browser, setBrowser] = useState<{
    owner: string;
    rootObj: string;
    trail: Array<{ name: string; obj: string }>;
    entries: KopiaObjectEntry[];
  } | null>(null);

  const [previewFile, setPreviewFile] = useState<{
    name: string;
    content: string;
    truncated: boolean;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const loadMounts = async () => {
    if (activeRepo !== "local") return;
    const data = await apiJson<{
      items?: Array<{ root: string; path: string }>;
    }>("/mounts").catch(() => null);
    if (data)
      setMounts(
        Object.fromEntries(
          (data.items ?? []).map((m) => [
            m.root,
            { mountPoint: m.path } as MountRecord,
          ]),
        ),
      );
  };

  const unmount = async (root: string) => {
    setError(null);
    try {
      const res = await apiJson<{ stale?: boolean }>(
        `/mounts/${encodeURIComponent(root)}`,
        { method: "DELETE" },
      );
      if (res.stale)
        setNotice(
          "That mount was already gone. Restart your Kopia server before mounting this snapshot again.",
        );
      setMounts((prev) => {
        const next = { ...prev };
        delete next[root];
        return next;
      });
      await loadMounts();
    } catch (e) {
      setError(`Unmount failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const refresh = useCallback(async () => {
    void loadMounts();
    setLoading(true);
    setError(null);
    try {
      const data = await apiJson<{
        snapshots?: KopiaSnapshot[];
        total?: number;
      }>("/snapshots");
      const list = Array.isArray(data.snapshots) ? data.snapshots : [];
      setSnapshots(list);
      setTotalCount(typeof data.total === "number" ? data.total : list.length);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const hostOptions = useMemo(() => {
    const map = new Map<string, { node: TermixHostNode; count: number }>();
    for (const s of snapshots) {
      const node = matchTermixHost(s);
      const cur = map.get(node.id);
      map.set(node.id, { node, count: (cur?.count || 0) + 1 });
    }
    return [...map.values()].sort((a, b) => a.node.order - b.node.order);
  }, [snapshots]);

  const filteredSnapshots = useMemo(() => {
    const byHost =
      hostFilter === "all"
        ? snapshots
        : snapshots.filter((s) => matchTermixHost(s).id === hostFilter);
    if (!latestOnly) return byHost;
    const seen = new Map<string, KopiaSnapshot>();
    for (const s of byHost) {
      const key = `${ownerOf(s)}:${pathOf(s)}`;
      const prev = seen.get(key);
      const t = Date.parse(s.endTime ?? s.startTime ?? "") || 0;
      const prevT = prev
        ? Date.parse(prev.endTime ?? prev.startTime ?? "") || 0
        : -1;
      if (!prev || t > prevT) seen.set(key, s);
    }
    return [...seen.values()];
  }, [snapshots, hostFilter, latestOnly]);

  const groupedSnapshots = useMemo(() => {
    const buckets = new Map<
      string,
      { node: TermixHostNode; rows: KopiaSnapshot[] }
    >();
    for (const s of filteredSnapshots) {
      const node = matchTermixHost(s);
      const existing = buckets.get(node.id);
      if (existing) existing.rows.push(s);
      else buckets.set(node.id, { node, rows: [s] });
    }
    return [...buckets.values()].sort((a, b) => a.node.order - b.node.order);
  }, [filteredSnapshots]);

  const openPolicy = async (snap: KopiaSnapshot) => {
    const host = hostOf(snap);
    const userName = userOf(snap);
    const p = pathOf(snap);
    const q = new URLSearchParams({ host, userName, path: p }).toString();
    const key = `policy:${ownerOf(snap)}:${p}`;
    setBusyKey(key);
    setError(null);
    try {
      const rawData = await apiJson<KopiaPolicy>(`/policy?${q}`);
      const matched = Array.isArray(rawData.policies)
        ? (rawData.policies.find(
            (item) =>
              (item.target?.host || "") === host &&
              (item.target?.userName || "root") === userName &&
              (item.target?.path || "/") === p,
          )?.policy ??
          rawData.policies.find((item) => (item.target?.host || "") === host)
            ?.policy ??
          rawData.policies[0]?.policy)
        : undefined;
      const merged: KopiaPolicy = matched
        ? { ...matched, ...rawData }
        : rawData;
      setPolicyTarget({ snap, policy: merged });
      setPolicyTab("retention");
    } catch (e) {
      setError(
        `Policy load failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const mountSnap = async (snap: KopiaSnapshot) => {
    const key = `mount:${snap.id || `${ownerOf(snap)}:${pathOf(snap)}`}`;
    setBusyKey(key);
    setError(null);
    const root = (snap as { rootId?: string }).rootId || String(snap.root?.obj);
    if (mounts[root]) {
      await unmount(root);
      setBusyKey(null);
      return;
    }
    try {
      const res = await apiJson<MountRecord>("/mounts", {
        method: "POST",
        body: JSON.stringify({
          host: hostOf(snap),
          userName: userOf(snap),
          path: pathOf(snap),
          rootId: (snap as { rootId?: string }).rootId || snap.root?.obj,
        }),
      });
      setMounts((prev) => ({
        ...prev,
        [root]: {
          ...res,
          mountPoint: (res as { path?: string }).path ?? res.mountPoint,
        },
      }));
    } catch (e) {
      setError(`Mount failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const snapshotNow = async (snap: KopiaSnapshot) => {
    const key = `snap:${ownerOf(snap)}:${pathOf(snap)}`;
    setNotice(null);
    setBusyKey(key);
    setError(null);
    try {
      await apiJson("/snapshots/create", {
        method: "POST",
        body: JSON.stringify({
          host: hostOf(snap),
          userName: userOf(snap),
          path: pathOf(snap),
        }),
      });
      await refresh();
      setNotice(
        `Snapshot started for ${pathOf(snap)}. Refresh in a bit to see it.`,
      );
    } catch (e) {
      setError(
        `Snapshot failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const [fileQuery, setFileQuery] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const loadObjectEntries = async (objId: string) => {
    const data = await apiJson<{
      entries?: KopiaObjectEntry[];
      items?: KopiaObjectEntry[];
      children?: KopiaObjectEntry[];
    }>(`/objects/${encodeURIComponent(objId)}`);
    const raw = data.entries ?? data.items ?? data.children ?? [];
    return Array.isArray(raw) ? raw : [];
  };

  const openBrowser = async (snap: KopiaSnapshot) => {
    const anySnap = snap as KopiaSnapshot & {
      rootObjectId?: string;
      rootId?: string;
      dir?: string;
    };
    const rootObj =
      snap.root?.obj || anySnap.rootObjectId || anySnap.rootId || anySnap.dir;
    if (!rootObj) {
      setError("Snapshot has no root object ID");
      return;
    }
    setError(null);
    setPreviewFile(null);
    setPolicyTarget(null);
    setFileQuery("");
    try {
      const entries = await loadObjectEntries(rootObj);
      setBrowser({
        owner: `${ownerOf(snap)}:${pathOf(snap)}`,
        rootObj,
        trail: [{ name: pathOf(snap), obj: rootObj }],
        entries,
      });
    } catch (e) {
      setError(`Browse failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const openObjectDir = async (name: string, objId: string) => {
    if (!browser) return;
    setError(null);
    try {
      const entries = await loadObjectEntries(objId);
      setBrowser({
        ...browser,
        trail: [...browser.trail, { name, obj: objId }],
        entries,
      });
    } catch (e) {
      setError(
        `Folder load failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  const fetchObjectResponse = async (
    objId: string,
    filename: string,
  ): Promise<Response> => {
    let lastErr: Error | null = null;
    for (const base of API_BASES) {
      const url = withRepo(
        `${base}/objects/${encodeURIComponent(objId)}/download?name=${encodeURIComponent(filename)}`,
      );
      try {
        const res = await fetch(url, { credentials: "include" });
        if (res.ok) return res;
        const msg = await res.text().catch(() => "");
        lastErr = new Error(msg || `HTTP ${res.status}`);
      } catch (e) {
        lastErr = e instanceof Error ? e : new Error(String(e));
      }
    }
    throw lastErr || new Error("Unable to reach object download endpoint");
  };

  const viewObject = async (
    objId: string,
    filename: string,
    isLink = false,
  ) => {
    setError(null);
    setPreviewFile(null);
    setPreviewLoading(true);
    try {
      const res = await fetchObjectResponse(objId, filename);
      const buf = await res.arrayBuffer();
      const slice = buf.slice(0, 65536);
      const text = new TextDecoder("utf-8", { fatal: false }).decode(slice);
      setPreviewFile({
        name: filename,
        content: isLink
          ? `Symlink → ${text}\n\nThe snapshot stores the link, not the file it points to.`
          : text.includes("\u0000")
            ? "Binary file. Use Download instead."
            : text,
        truncated: buf.byteLength > 65536,
      });
    } catch (e) {
      setError(`View failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPreviewLoading(false);
    }
  };

  const downloadObject = async (objId: string, filename: string) => {
    setError(null);
    try {
      const res = await fetchObjectResponse(objId, filename);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = filename || objId;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
    } catch (e) {
      setError(
        `Download failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  const activePolicyEntries = useMemo(() => {
    if (!policyTarget || policyTab === "raw") return [];
    return summarizeSection(
      policyTarget.policy[policyTab] as Record<string, unknown> | undefined,
    );
  }, [policyTarget, policyTab]);

  return (
    <div className="flex h-full flex-col bg-[var(--bg-secondary,var(--surface,#1c141d))] text-[var(--text-primary,#f3e8f5)] text-xs overflow-hidden">
      <div className="flex items-center justify-between border-b border-[var(--border-color,var(--border,#38273a))] px-3 py-2 gap-2">
        <div>
          <div className="font-semibold text-sm">
            {activeRepo === "b2" ? "S3/B2 (read-only)" : "Local repository"}
          </div>
          <div className="text-[11px] text-[var(--text-muted,#9d88a2)]">
            {hostOptions.length} sources · {totalCount} total snapshots ·
            showing {filteredSnapshots.length}
            {snapshots.length > 0 &&
              ` · ${formatBytes(
                [
                  ...snapshots
                    .reduce((latest, x) => {
                      const k = `${ownerOf(x)}:${pathOf(x)}`;
                      const prev = latest.get(k);
                      if (!prev || String(x.startTime) > String(prev.startTime))
                        latest.set(k, x);
                      return latest;
                    }, new Map<string, KopiaSnapshot>())
                    .values(),
                ].reduce(
                  (sum, x) => sum + ((x as { bytes?: number }).bytes ?? 0),
                  0,
                ),
              )} in latest snapshots`}
            {snapshots.length > 0 &&
              ` · newest ${new Date(Math.max(0, ...snapshots.map((x) => Date.parse(x.startTime ?? "") || 0))).toLocaleString()}`}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded border border-[var(--border-color,var(--border,#463148))] p-1.5 hover:bg-[var(--hover-bg,#2a1e2c)]"
          title="Refresh snapshots"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
          />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-color,var(--border,#38273a))] px-3 py-2">
        <select
          value={hostFilter}
          onChange={(e) => setHostFilter(e.target.value)}
          className="rounded border border-[var(--border-color,var(--border,#463148))] bg-[var(--bg-primary,#140e15)] px-2 py-1 text-[11px]"
        >
          <option value="all">All Hosts ({snapshots.length})</option>
          {hostOptions.map(({ node, count }) => (
            <option key={node.id} value={node.id}>
              {node.folder} / {node.label} ({count})
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setLatestOnly((v) => !v)}
          className={`rounded border px-2 py-1 text-[11px] ${
            latestOnly
              ? "border-accent-brand text-accent-brand"
              : "border-[var(--border-color,var(--border,#463148))]"
          }`}
        >
          Latest Only
        </button>
        <select
          value={groupMode}
          onChange={(e) =>
            setGroupMode(
              e.target.value as
                "tree" | "dir-tree" | "host-dir" | "dir" | "host-path" | "flat",
            )
          }
          className="rounded border border-[var(--border-color,var(--border,#463148))] bg-[var(--bg-primary,#140e15)] px-2 py-1 text-[11px]"
        >
          <option value="tree">Group: Host Tree</option>
          <option value="dir-tree">Group: Directory Tree</option>
          <option value="host-dir">Group: Host → Directory</option>
          <option value="dir">Group: Directory</option>
          <option value="host-path">Group: Host → Path</option>
          <option value="flat">Group: Flat</option>
        </select>
      </div>

      {(Object.entries(mounts) as Array<[string, MountRecord]>).map(
        ([root, m]) => (
          <div
            key={root}
            className="flex items-center justify-between gap-2 border-b border-accent-brand px-3 py-1"
          >
            <span className="truncate">Mounted at {m.mountPoint}</span>
            <button
              type="button"
              className="border border-accent-brand px-2"
              onClick={() => void unmount(root)}
            >
              Unmount
            </button>
          </div>
        ),
      )}

      {notice && (
        <div className="border-b border-accent-brand px-3 py-1.5">{notice}</div>
      )}

      {error &&
        !(
          snapshots.length > 0 &&
          error.includes("Not available to plugin views")
        ) && (
          <div className="border-b border-red-900 bg-red-950/60 px-3 py-1.5 text-red-200">
            {error}
          </div>
        )}

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left">
          <thead className="sticky top-0 bg-[var(--bg-primary,#140e15)] text-[10px] uppercase text-[var(--text-muted,#9d88a2)]">
            <tr>
              <th className="px-3 py-1.5">Path</th>
              <th className="px-3 py-1.5">Host / Owner</th>
              <th className="px-3 py-1.5">Snapshot Time</th>
              <th className="px-3 py-1.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {groupedSnapshots.map(({ node, rows }) => {
              const isCollapsed = groupMode === "tree" && !!collapsed[node.id];
              return (
                <FragmentRows
                  key={node.id}
                  node={node}
                  rows={rows}
                  groupMode={groupMode}
                  isCollapsed={isCollapsed}
                  busyKey={busyKey}
                  mounts={mounts}
                  onToggle={() =>
                    setCollapsed((prev) => ({
                      ...prev,
                      [node.id]: !prev[node.id],
                    }))
                  }
                  onBrowse={(s) => void openBrowser(s)}
                  onPolicy={(s) => {
                    setBrowser(null);
                    setPreviewFile(null);
                    void openPolicy(s);
                  }}
                  onMount={(s) => void mountSnap(s)}
                  onSnap={(s) => void snapshotNow(s)}
                  collapsedDirs={collapsedDirs}
                  setCollapsedDirs={setCollapsedDirs}
                />
              );
            })}
          </tbody>
        </table>
      </div>

      {(policyTarget || browser || previewFile || previewLoading) && (
        <div className="flex h-1/2 min-h-0 shrink-0 border-t border-[var(--border-color,var(--border,#38273a))] bg-[var(--bg-primary,#140e15)]">
          {policyTarget && (
            <div className="min-h-0 min-w-0 flex-1 border-t border-[var(--border-color,var(--border,#38273a))] bg-[var(--bg-primary,#140e15)] flex flex-col">
              <div className="flex items-center justify-between border-b border-[var(--border-color,var(--border,#38273a))] px-3 py-1.5">
                <span className="flex items-center gap-1.5 font-medium">
                  <Shield className="h-3.5 w-3.5 text-accent-brand" />
                  Policy · {pathOf(policyTarget.snap)} (
                  {ownerOf(policyTarget.snap)})
                </span>
                <button
                  type="button"
                  onClick={() => setPolicyTarget(null)}
                  className="text-[var(--text-muted,#9d88a2)] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex gap-3 border-b border-[var(--border-color,var(--border,#38273a))] px-3 py-1 text-[11px]">
                {(
                  [
                    "retention",
                    "files",
                    "scheduling",
                    "compression",
                    "raw",
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setPolicyTab(tab)}
                    className={
                      policyTab === tab
                        ? "text-accent-brand font-medium"
                        : "text-[var(--text-muted,#9d88a2)]"
                    }
                  >
                    {tab[0].toUpperCase() + tab.slice(1)}
                  </button>
                ))}
              </div>
              <div className="flex-1 overflow-auto p-3">
                {policyTab === "raw" ? (
                  <pre className="font-mono text-[11px] whitespace-pre-wrap">
                    {JSON.stringify(policyTarget.policy, null, 2)}
                  </pre>
                ) : activePolicyEntries.length === 0 ? (
                  <div className="text-[var(--text-muted,#9d88a2)]">
                    No overrides set for this section (inheriting defaults).
                  </div>
                ) : (
                  <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {activePolicyEntries.map(([label, value]) => (
                      <div
                        key={label}
                        className="rounded border border-[var(--border-color,var(--border,#38273a))] px-2 py-1"
                      >
                        <dt className="text-[10px] text-[var(--text-muted,#9d88a2)]">
                          {label}
                        </dt>
                        <dd className="text-[11px] font-medium">{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            </div>
          )}

          {previewLoading && (
            <div className="flex-[2] border-l border-[var(--border-color,var(--border,#38273a))] px-3 py-2 text-[11px] text-[var(--text-muted,#9d88a2)]">
              Loading file preview…
            </div>
          )}

          {previewFile && (
            <div className="min-h-0 min-w-0 flex-[2] border-l border-[var(--border-color,var(--border,#38273a))] bg-[var(--bg-primary,#140e15)] flex flex-col">
              <div className="flex items-center justify-between border-b border-[var(--border-color,var(--border,#38273a))] px-3 py-1.5">
                <span className="truncate font-medium">
                  Preview · {previewFile.name}
                  {previewFile.truncated ? " (first 64 KB)" : ""}
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  className="text-[var(--text-muted,#9d88a2)] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <pre className="flex-1 overflow-auto p-2.5 font-mono text-[11px] whitespace-pre-wrap break-all">
                {previewFile.content}
              </pre>
            </div>
          )}

          {browser && (
            <div className="order-first min-h-0 min-w-0 flex-1 border-t border-[var(--border-color,var(--border,#38273a))] bg-[var(--bg-primary,#140e15)] flex flex-col">
              <div className="flex items-center justify-between border-b border-[var(--border-color,var(--border,#38273a))] px-3 py-1.5">
                <span className="truncate font-medium">
                  {browser.trail.map((t, i) => (
                    <button
                      key={`${i}:${t.obj}`}
                      type="button"
                      className="mr-1 hover:underline"
                      onClick={() => {
                        setFileQuery("");
                        void loadObjectEntries(t.obj)
                          .then((entries) =>
                            setBrowser({
                              ...browser,
                              trail: browser.trail.slice(0, i + 1),
                              entries,
                            }),
                          )
                          .catch((err) =>
                            setError(`Folder load failed: ${String(err)}`),
                          );
                      }}
                    >
                      {i > 0 ? "/ " : ""}
                      {t.name}
                    </button>
                  ))}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setBrowser(null);
                    setPreviewFile(null);
                  }}
                  className="text-[var(--text-muted,#9d88a2)] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <input
                value={fileQuery}
                onChange={(e) => setFileQuery(e.target.value)}
                placeholder="Filter this folder"
                className="border-b border-[var(--border-color,var(--border,#38273a))] bg-transparent px-3 py-1 text-[11px] outline-none"
              />
              <div className="flex-1 overflow-auto divide-y divide-[var(--border-color,var(--border,#2b1e2d))]">
                {browser.entries
                  .filter((e) =>
                    e.name.toLowerCase().includes(fileQuery.toLowerCase()),
                  )
                  .map((entry) => {
                    const isDir =
                      entry.type === "d" ||
                      entry.type === "directory" ||
                      /^I*k/.test(entry.obj ?? "");
                    return (
                      <div
                        key={`${entry.name}:${entry.obj || ""}`}
                        className="flex items-center justify-between px-3 py-1.5"
                      >
                        <button
                          type="button"
                          disabled={!isDir || !entry.obj}
                          onClick={() =>
                            isDir &&
                            entry.obj &&
                            (setFileQuery(""),
                            void openObjectDir(entry.name, entry.obj))
                          }
                          className="flex items-center gap-2 text-left min-w-0 flex-1 disabled:cursor-default"
                        >
                          {isDir ? (
                            <Folder className="h-3.5 w-3.5 text-accent-brand shrink-0" />
                          ) : (
                            <FileText className="h-3.5 w-3.5 text-[var(--text-muted,#9d88a2)] shrink-0" />
                          )}
                          <span className="truncate">{entry.name}</span>
                        </button>
                        <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted,#9d88a2)]">
                          <span>
                            {isDir
                              ? "dir"
                              : String(entry.type) === "s"
                                ? "link"
                                : formatBytes(entry.size || 0)}
                          </span>
                          {!isDir && entry.obj && (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void viewObject(
                                    entry.obj!,
                                    entry.name,
                                    String(entry.type) === "s",
                                  )
                                }
                                className="rounded border border-[var(--border-color,var(--border,#463148))] px-1.5 py-0.5 text-[10px] text-[var(--text-primary,#f3e8f5)] hover:bg-[var(--hover-bg,#2a1e2c)]"
                                title="View file"
                              >
                                View
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void downloadObject(entry.obj!, entry.name)
                                }
                                className="text-accent-brand hover:underline"
                                title="Download"
                              >
                                <Download className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function formatSnapshotDateTime(snap: KopiaSnapshot): string {
  const raw = snap.endTime ?? snap.startTime;
  if (!raw) return "—";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return String(raw);
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(parsed);
}

function dirOf(snap: KopiaSnapshot): string {
  const p = pathOf(snap);
  if (!p || p === "/") return "/";
  const trimmed = p.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx <= 0 ? "/" : trimmed.slice(0, idx);
}

function PolicyInspector(props: {
  policy: Record<string, unknown> | null;
  tab: "retention" | "files" | "scheduling" | "compression" | "raw";
}) {
  const { policy, tab } = props;
  if (!policy) {
    return (
      <div className="p-3 text-[11px] text-[var(--text-muted,#9d88a2)]">
        No policy data returned for this target.
      </div>
    );
  }

  const retention = (policy.retention || {}) as Record<string, unknown>;
  const files = (policy.files || {}) as Record<string, unknown>;
  const scheduling = (policy.scheduling || {}) as Record<string, unknown>;
  const compression = (policy.compression || {}) as Record<string, unknown>;
  const ignoreRules = Array.isArray(files.ignoreRules) ? files.ignoreRules : [];
  const dotIgnoreFiles = Array.isArray(files.dotIgnoreFiles)
    ? files.dotIgnoreFiles
    : [];
  const timeOfDay = Array.isArray(scheduling.timeOfDay)
    ? scheduling.timeOfDay
    : [];

  if (tab === "raw") {
    return (
      <pre className="m-0 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-[var(--text-primary,#f3e8f5)]">
        {JSON.stringify(policy, null, 2)}
      </pre>
    );
  }

  if (tab === "retention") {
    const cards: Array<[string, string]> = [
      ["Latest", formatPolicyValue(retention.keepLatest)],
      ["Hourly", formatPolicyValue(retention.keepHourly)],
      ["Daily", formatPolicyValue(retention.keepDaily)],
      ["Weekly", formatPolicyValue(retention.keepWeekly)],
      ["Monthly", formatPolicyValue(retention.keepMonthly)],
      ["Annual", formatPolicyValue(retention.keepAnnual)],
    ];
    return (
      <div className="grid grid-cols-2 gap-2 p-3 text-[11px] sm:grid-cols-3">
        {cards.map(([label, val]) => (
          <div
            key={label}
            className="rounded border border-[var(--border-color,var(--border,#38273a))] bg-[var(--bg-secondary,#1c131d)]/70 px-2.5 py-2"
          >
            <div className="text-[10px] uppercase tracking-wide text-[var(--text-muted,#9d88a2)]">
              {label}
            </div>
            <div className="mt-0.5 font-mono">{val}</div>
          </div>
        ))}
      </div>
    );
  }

  if (tab === "files") {
    return (
      <div className="space-y-3 p-3 text-[11px]">
        <div className="flex flex-wrap gap-2">
          <span className="rounded bg-white/5 px-2 py-1">
            Max file size:{" "}
            <strong className="font-mono">
              {formatPolicyValue(files.maxFileSize)}
            </strong>
          </span>
          <span className="rounded bg-white/5 px-2 py-1">
            Skip parent dot-ignores:{" "}
            <strong className="font-mono">
              {formatPolicyValue(files.noParentDotIgnore)}
            </strong>
          </span>
          <span className="rounded bg-white/5 px-2 py-1">
            Ignore rules:{" "}
            <strong className="font-mono">{ignoreRules.length}</strong>
          </span>
        </div>
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-[var(--text-muted,#9d88a2)]">
            Ignore Rules
          </div>
          {ignoreRules.length === 0 ? (
            <div className="text-[var(--text-muted,#9d88a2)]">None</div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {ignoreRules.map((r, i) => (
                <code
                  key={i}
                  className="rounded bg-black/30 px-2 py-0.5 font-mono text-[11px]"
                >
                  {String(r)}
                </code>
              ))}
            </div>
          )}
        </div>
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-[var(--text-muted,#9d88a2)]">
            Dot-Ignore Files
          </div>
          <div className="font-mono text-[var(--text-muted,#9d88a2)]">
            {dotIgnoreFiles.length
              ? dotIgnoreFiles.join(", ")
              : "Default / None"}
          </div>
        </div>
      </div>
    );
  }

  if (tab === "scheduling") {
    return (
      <div className="space-y-2.5 p-3 text-[11px]">
        <div className="flex flex-wrap gap-2">
          <span className="rounded bg-white/5 px-2 py-1">
            Interval:{" "}
            <strong className="font-mono">
              {formatPolicyValue(
                scheduling.intervalSeconds ?? scheduling.interval,
              )}
            </strong>
          </span>
          <span className="rounded bg-white/5 px-2 py-1">
            Manual:{" "}
            <strong className="font-mono">
              {scheduling.manual === false ? "Disabled" : "Enabled"}
            </strong>
          </span>
          <span className="rounded bg-white/5 px-2 py-1">
            Run missed:{" "}
            <strong className="font-mono">
              {formatPolicyValue(scheduling.runMissed)}
            </strong>
          </span>
        </div>
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-[var(--text-muted,#9d88a2)]">
            Scheduled Times (12h)
          </div>
          {timeOfDay.length === 0 ? (
            <div className="text-[var(--text-muted,#9d88a2)]">
              Interval-based only
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {timeOfDay.map((t, i) => {
                const entry = (
                  t && typeof t === "object" ? t : { hour: t, minute: 0 }
                ) as { hour?: number; minute?: number };
                const h = Number(entry.hour ?? 0);
                const m = String(Number(entry.minute ?? 0)).padStart(2, "0");
                const suffix = h >= 12 ? "PM" : "AM";
                const h12 = h % 12 === 0 ? 12 : h % 12;
                return (
                  <span
                    key={i}
                    className="rounded bg-purple-500/20 px-2 py-0.5 font-mono text-purple-100"
                  >
                    {h12}:{m} {suffix}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-2 p-3 text-[11px] sm:grid-cols-3">
      <div className="rounded border border-[var(--border-color,var(--border,#38273a))] bg-[var(--bg-secondary,#1c131d)]/70 px-2.5 py-2">
        <div className="text-[10px] uppercase tracking-wide text-[var(--text-muted,#9d88a2)]">
          Algorithm
        </div>
        <div className="mt-0.5 font-mono">
          {formatPolicyValue(
            compression.compressorName ?? compression.algorithm,
          )}
        </div>
      </div>
      <div className="rounded border border-[var(--border-color,var(--border,#38273a))] bg-[var(--bg-secondary,#1c131d)]/70 px-2.5 py-2">
        <div className="text-[10px] uppercase tracking-wide text-[var(--text-muted,#9d88a2)]">
          Min Size
        </div>
        <div className="mt-0.5 font-mono">
          {formatPolicyValue(compression.minSize)}
        </div>
      </div>
      <div className="rounded border border-[var(--border-color,var(--border,#38273a))] bg-[var(--bg-secondary,#1c131d)]/70 px-2.5 py-2">
        <div className="text-[10px] uppercase tracking-wide text-[var(--text-muted,#9d88a2)]">
          Max Size
        </div>
        <div className="mt-0.5 font-mono">
          {formatPolicyValue(compression.maxSize)}
        </div>
      </div>
    </div>
  );
}

function snapTimeMs(s: KopiaSnapshot): number {
  const raw = s.endTime ?? s.startTime ?? "";
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : 0;
}

function groupRowsByPath(
  rows: KopiaSnapshot[],
): Array<{ path: string; rows: KopiaSnapshot[] }> {
  const map = new Map<string, KopiaSnapshot[]>();
  for (const r of rows) {
    const key = pathOf(r) || "/";
    const arr = map.get(key);
    if (arr) arr.push(r);
    else map.set(key, [r]);
  }
  return [...map.entries()]
    .map(([path, list]) => ({
      path,
      rows: [...list].sort((a, b) => snapTimeMs(b) - snapTimeMs(a)),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

interface DirTreeNode {
  key: string;
  name: string;
  fullPath: string;
  depth: number;
  directRows: KopiaSnapshot[];
  totalCount: number;
  children: DirTreeNode[];
}

function buildDirTree(rows: KopiaSnapshot[]): DirTreeNode[] {
  interface MutableNode {
    key: string;
    name: string;
    fullPath: string;
    depth: number;
    directRows: KopiaSnapshot[];
    children: Map<string, MutableNode>;
  }
  const root: MutableNode = {
    key: "",
    name: "/",
    fullPath: "/",
    depth: 0,
    directRows: [],
    children: new Map(),
  };

  for (const snap of rows) {
    const rawPath = (pathOf(snap) || "/").replace(/\/+$/, "") || "/";
    const parts = rawPath === "/" ? [] : rawPath.split("/").filter(Boolean);
    let cur = root;
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      acc += "/" + parts[i];
      let next = cur.children.get(acc);
      if (!next) {
        next = {
          key: acc,
          name: parts[i],
          fullPath: acc,
          depth: i + 1,
          directRows: [],
          children: new Map(),
        };
        cur.children.set(acc, next);
      }
      cur = next;
    }
    cur.directRows.push(snap);
  }

  const finalize = (n: MutableNode): DirTreeNode => {
    const children = [...n.children.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(finalize);
    const childTotal = children.reduce((sum, c) => sum + c.totalCount, 0);
    return {
      key: n.key,
      name: n.name,
      fullPath: n.fullPath,
      depth: n.depth,
      directRows: n.directRows,
      totalCount: n.directRows.length + childTotal,
      children,
    };
  };

  return root.directRows.length > 0 || root.children.size === 0
    ? [finalize(root)]
    : [...root.children.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(finalize);
}

function groupRowsByDir(
  rows: KopiaSnapshot[],
): Array<{ dir: string; rows: KopiaSnapshot[] }> {
  const map = new Map<string, KopiaSnapshot[]>();
  for (const r of rows) {
    const d = dirOf(r);
    const arr = map.get(d);
    if (arr) arr.push(r);
    else map.set(d, [r]);
  }
  return [...map.entries()]
    .map(([dir, list]) => ({
      dir,
      rows: [...list].sort((a, b) => snapTimeMs(b) - snapTimeMs(a)),
    }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

interface DirTreeNode {
  key: string;
  name: string;
  fullPath: string;
  depth: number;
  directRows: KopiaSnapshot[];
  totalCount: number;
  children: DirTreeNode[];
}

function renderDirTreeRows(
  nodes: DirTreeNode[],
  prefix: string,
  collapsedDirs: Record<string, boolean>,
  setCollapsedDirs: React.Dispatch<
    React.SetStateAction<Record<string, boolean>>
  >,
  renderSnapRow: (
    snap: KopiaSnapshot,
    indentPx: number,
    idx: number,
  ) => React.ReactNode,
): React.ReactNode {
  return nodes.map((n) => {
    const key = prefix + ":" + (n.fullPath || n.key || "/");
    const isCollapsed = Boolean(collapsedDirs[key]);
    const padPx = 12 + n.depth * 14;
    return (
      <Fragment key={key}>
        <tr
          onClick={() => setCollapsedDirs((p) => ({ ...p, [key]: !p[key] }))}
          className="cursor-pointer border-b border-[var(--border-color,var(--border,#2b1e2d))] bg-[var(--bg-secondary,#1c131d)]/80 hover:bg-[var(--hover-bg,#2a1e2c)]/70"
        >
          <td
            colSpan={4}
            style={{ paddingLeft: padPx + "px" }}
            className="py-1.5 pr-3 text-[11px] font-mono"
          >
            <span className="mr-1.5 inline-block w-3">
              {isCollapsed ? "▸" : "▾"}
            </span>
            <span>{n.name === "/" ? "/" : n.name + "/"}</span>
            <span className="ml-2 text-[10px] text-[var(--text-muted,#9d88a2)]">
              ({n.totalCount})
            </span>
          </td>
        </tr>
        {!isCollapsed &&
          n.directRows.map((snap, idx) => renderSnapRow(snap, padPx + 14, idx))}
        {!isCollapsed &&
          n.children.length > 0 &&
          renderDirTreeRows(
            n.children,
            key,
            collapsedDirs,
            setCollapsedDirs,
            renderSnapRow,
          )}
      </Fragment>
    );
  });
}
function FragmentRows(props: {
  node: TermixHostNode;
  rows: KopiaSnapshot[];
  groupMode: "tree" | "dir-tree" | "host-dir" | "dir" | "host-path" | "flat";
  isCollapsed: boolean;
  busyKey: string | null;
  mounts: Record<string, MountRecord>;
  collapsedDirs: Record<string, boolean>;
  setCollapsedDirs: React.Dispatch<
    React.SetStateAction<Record<string, boolean>>
  >;
  onToggle: () => void;
  onBrowse: (s: KopiaSnapshot) => void;
  onPolicy: (s: KopiaSnapshot) => void;
  onMount: (s: KopiaSnapshot) => void;
  onSnap: (s: KopiaSnapshot) => void;
}) {
  const {
    node,
    rows,
    groupMode,
    isCollapsed,
    busyKey,
    mounts,
    collapsedDirs,
    setCollapsedDirs,
    onToggle,
    onBrowse,
    onPolicy,
    onMount,
    onSnap,
  } = props;
  return (
    <>
      {groupMode === "tree" && (
        <tr className="bg-[var(--bg-primary,#140e15)]/70 border-y border-[var(--border-color,var(--border,#38273a))]">
          <td colSpan={4} className="px-3 py-1.5">
            <button
              type="button"
              onClick={onToggle}
              className="flex items-center gap-1.5 font-medium"
            >
              {isCollapsed ? (
                <ChevronRight className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
              <span>
                {node.folder} / {node.label}
              </span>
              <span className="text-[var(--text-muted,#9d88a2)] font-normal">
                (
                {[...new Set(rows.map(ownerOf).filter(Boolean))].join(", ") ||
                  node.sshHint}
                ) · {rows.length}
              </span>
            </button>
          </td>
        </tr>
      )}
      {!isCollapsed &&
        rows.map((snap, idx) => {
          const p = pathOf(snap);
          const owner = ownerOf(snap);
          const mKey = `mount:${snap.id || `${owner}:${p}`}`;
          const mounted =
            mounts[
              (snap as { rootId?: string }).rootId || String(snap.root?.obj)
            ];
          return (
            <tr
              key={snap.id || `${owner}:${p}:${idx}`}
              className="border-b border-[var(--border-color,var(--border,#2b1e2d))] hover:bg-[var(--hover-bg,#2a1e2c)]/60"
            >
              <td className="px-3 py-1.5 font-mono text-[11px]">
                <button
                  type="button"
                  onClick={() => onBrowse(snap)}
                  className="text-left hover:text-accent-brand hover:underline"
                >
                  {p}
                </button>
                {mounted?.mountPoint && (
                  <div className="text-[10px] text-emerald-300 truncate">
                    mounted: {mounted.mountPoint}
                  </div>
                )}
              </td>
              <td className="px-3 py-1.5 text-[11px] text-[var(--text-muted,#9d88a2)]">
                {node.label} ({owner})
              </td>
              <td className="px-3 py-1.5 text-[11px] whitespace-nowrap text-[var(--text-muted,#9d88a2)]">
                {formatSnapshotDateTime(snap)}
              </td>
              <td className="px-3 py-1.5 text-right whitespace-nowrap">
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={busyKey === `policy:${owner}:${p}`}
                    onClick={() => onPolicy(snap)}
                    className="rounded bg-sky-500/20 px-2 py-0.5 text-[11px] text-sky-200 hover:bg-sky-500/30 disabled:opacity-50"
                  >
                    Policy
                  </button>
                  {activeRepo === "local" && (
                    <>
                      <button
                        type="button"
                        disabled={busyKey === mKey}
                        onClick={() => onMount(snap)}
                        className="rounded bg-slate-500/25 px-2 py-0.5 text-[11px] text-slate-100 hover:bg-slate-500/40 disabled:opacity-50"
                      >
                        {mounted ? "Unmount" : "Mount"}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `snap:${owner}:${p}`}
                        onClick={() => onSnap(snap)}
                        className="rounded bg-purple-500/30 px-2 py-0.5 text-[11px] text-purple-100 hover:bg-purple-500/45 disabled:opacity-50"
                      >
                        Snap
                      </button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          );
        })}
    </>
  );
}

export function activate(app: TermixApp): void {
  app.registerRailItem({
    id: "kopia",
    icon: HardDrive,
    titleKey: "tab.title",
    kind: "tab",
    permission: "use",
    order: 85,
  });
  app.registerTab("kopia", KopiaBackupsTab, {
    titleKey: "tab.title",
    icon: HardDrive,
    singleton: true,
    hostless: true,
  });
}
