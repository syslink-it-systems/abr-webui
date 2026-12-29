// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { fileBackupScopeSummary } from "@/services/api.http";
import type {
  AgentBackupPoint,
  AgentRegistrationToken,
  AgentTokenInfo,
  BackupJob,
  FileBackupJobInput,
  FileBackupSettings,
  FileBackupStored,
  NetworkEntry,
  NetworkPlace,
  Repository,
  NetworkDevice,
  WindowsAgent,
} from "@/types";
import { nextRun, plainSchedule } from "./inventoryBackups";

const GiB = 1024 ** 3;

/** The demo's id of a machine's backup: files:sim:<agent>:<time>, which the
 *  demo's file-level restore opens as a Windows machine. */
export const simFilePointId = (agentId: string, at: string) => `files:sim:${agentId}:${at}`;

export function parseSimFilePointId(id: string): { agentId: string; at: string } | null {
  const match = /^files:sim:([^:]+):(.+)$/.exec(id);
  return match ? { agentId: match[1], at: match[2] } : null;
}

const OFFLINE = { ok: false, message: "The device is not connected", code: "device_offline" } as const;

type NetworkOutcome<T> = { ok: true; value: T } | { ok: false; message: string; code: string | null };

/** The network around the demo's file server: a NAS that asks for an account, and the file server itself. */
function createSimNetwork() {
  const servers = [
    { name: "NAS01", address: "10.0.20.40", needsAccount: true },
    { name: "FS01", address: "10.0.20.15", needsAccount: false },
  ];
  const folders = new Map<string, string[]>([
    ["\\\\nas01", ["backups", "media"]],
    ["\\\\nas01\\backups", ["sys-protect", "old"]],
    ["\\\\fs01", ["Shares"]],
  ]);
  const entry = (path: string, name: string): NetworkEntry => ({
    name,
    kind: path.split("\\").length === 3 ? "share" : "folder",
    path: `${path}\\${name}`,
    address: null,
    comment: null,
  });
  return {
    browse({ path, username }: NetworkPlace): NetworkOutcome<NetworkEntry[]> {
      if (!path) {
        return {
          ok: true,
          value: servers.map(({ name, address }) => ({ name, kind: "server", path: `\\\\${name}`, address, comment: null })),
        };
      }
      const host = path.split("\\")[2].toLowerCase();
      const server = servers.find((s) => s.name.toLowerCase() === host || s.address === host);
      if (!server) return { ok: false, message: `FS01: ${path} was not found`, code: "network_not_found" };
      if (server.needsAccount && !username) {
        return { ok: false, message: `FS01: ${server.name} refused the sign-in`, code: "network_sign_in_refused" };
      }
      return { ok: true, value: (folders.get(path.toLowerCase()) ?? []).map((name) => entry(path, name)) };
    },
    makeFolder({ path }: NetworkPlace): NetworkOutcome<null> {
      const cut = path.lastIndexOf("\\");
      const parent = path.slice(0, cut).toLowerCase();
      const name = path.slice(cut + 1);
      const there = folders.get(parent) ?? [];
      if (there.some((other) => other.toLowerCase() === name.toLowerCase())) {
        return { ok: false, message: `FS01: ${path} exists already`, code: "network_exists" };
      }
      folders.set(parent, [...there, name].sort());
      return { ok: true, value: null };
    },
  };
}

/** The demo's Windows machines with a backup agent: a file server and a laptop
 *  that is switched off. Their last reports follow the clock. */
export function createSimAgents() {
  const network = createSimNetwork();
  let agents: WindowsAgent[] = [
    {
      id: "sim-agent-fs01",
      hostname: "FS01",
      domain: "corp.example",
      osName: "Windows Server 2022 Standard",
      osVersion: "10.0.20348",
      osKind: "server",
      agentVersion: "1.5.0",
      followsCertificate: true,
      reachesNetwork: true,
      connected: true,
      address: "10.0.20.15",
      volumes: [
        { mountPoint: "C:\\", label: "System", fileSystem: "NTFS", sizeBytes: 127 * GiB, freeBytes: 61 * GiB },
        { mountPoint: "D:\\", label: "Shares", fileSystem: "NTFS", sizeBytes: 2048 * GiB, freeBytes: 734 * GiB },
      ],
      registeredAt: "2026-12-01T08:12:00Z",
      lastSeenAt: null,
      status: "online",
    },
    {
      id: "sim-agent-ws17",
      hostname: "WS17",
      domain: "corp.example",
      osName: "Windows 11 Pro",
      osVersion: "10.0.26100",
      osKind: "client",
      agentVersion: "1.2.0",
      followsCertificate: false,
      reachesNetwork: false,
      connected: false,
      address: "10.0.30.117",
      volumes: [{ mountPoint: "C:\\", label: "", fileSystem: "NTFS", sizeBytes: 476 * GiB, freeBytes: 212 * GiB }],
      registeredAt: "2026-12-03T14:40:00Z",
      lastSeenAt: "2026-12-19T17:58:00Z",
      status: "offline",
    },
  ];

  let tokens: AgentTokenInfo[] = [
    {
      id: "sim-token-rollout",
      createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      createdBy: "admin",
      expiresAt: new Date(Date.now() + 4 * 86_400_000).toISOString(),
      registrations: 2,
    },
  ];

  return {
    tokens(): AgentTokenInfo[] {
      return [...tokens];
    },
    revokeToken(id: string): void {
      tokens = tokens.filter((entry) => entry.id !== id);
    },
    list(): WindowsAgent[] {
      const now = new Date().toISOString();
      return agents.map((a) => (a.status === "online" ? { ...a, lastSeenAt: now } : a));
    },
    device(id: string | null | undefined): NetworkDevice | null {
      const agent = agents.find((a) => a.id === id);
      return agent ? { id: agent.id, name: agent.hostname, connected: agent.connected } : null;
    },
    browse(agentId: string, place: NetworkPlace): NetworkOutcome<NetworkEntry[]> {
      return agents.some((a) => a.id === agentId && a.connected) ? network.browse(place) : OFFLINE;
    },
    makeFolder(agentId: string, place: NetworkPlace): NetworkOutcome<null> {
      return agents.some((a) => a.id === agentId && a.connected) ? network.makeFolder(place) : OFFLINE;
    },
    remove(id: string): void {
      agents = agents.filter((a) => a.id !== id);
    },
    /** A week of nightly backups of each machine. */
    backups(agentId: string): AgentBackupPoint[] {
      const agent = agents.find((a) => a.id === agentId);
      if (!agent) return [];
      const today = new Date();
      today.setUTCHours(22, 0, 0, 0);
      return Array.from({ length: 7 }, (_, i) => {
        const at = new Date(today.getTime() - (i + 1) * 86_400_000).toISOString();
        // The file server's job is incremental, with a full at the start of the week
        const type = agent.osKind === "server" && i < 6 ? "incremental" : "full";
        return {
          id: simFilePointId(agent.id, at),
          createdAt: at,
          sizeBytes: Math.round((agent.osKind === "server" ? 38 : 6.4) * GiB * (1 - i * 0.01) * (type === "full" ? 1 : 0.03)),
          agentId: agent.id,
          agentName: agent.hostname,
          jobId: `sim-file-job-${agent.id}`,
          jobName: `${agent.hostname} files`,
          repositoryId: "repo-primary",
          repositoryName: "Primary repository",
          paths: agent.osKind === "server" ? ["C:\\Users", "D:\\Shares"] : ["C:\\Users"],
          type,
          restorable: true,
        };
      });
    },
    token(validDays = 7): AgentRegistrationToken {
      const serverUrl = window.location.origin;
      const token = `abrt_demo${Math.random().toString(36).slice(2, 14)}`;
      const id = `sim-token-${Date.now()}`;
      const expiresAt = new Date(Date.now() + validDays * 86_400_000).toISOString();
      tokens = [{ id, createdAt: new Date().toISOString(), createdBy: "admin", expiresAt, registrations: 0 }, ...tokens];
      return {
        id,
        token,
        expiresAt,
        serverUrl,
        thumbprint: null,
        installCommand: `msiexec /i sys-protect-agent.msi /qn SERVER="${serverUrl}" TOKEN="${token}"`,
        installerAvailable: false,
      };
    },
  };
}

/** A file-backup job's record with these settings, as the appliance answers it. */
export function demoFileJob(
  base: Pick<BackupJob, "id" | "name" | "description" | "createdAt"> & Partial<BackupJob>,
  settings: FileBackupSettings,
  enabled: boolean,
): BackupJob {
  return {
    vmIds: [],
    retention: { keepDays: 0 },
    options: { appAware: false, encryption: false, compression: 0, dedup: false },
    lastStatus: null,
    lastRunAt: null,
    successRate: null,
    recentRuns: [],
    accent: "cyan",
    ...base,
    type: "file-backup",
    scopeSummary: fileBackupScopeSummary(settings),
    repositoryId: settings.repository.id ?? "",
    schedule: plainSchedule(settings.schedule),
    manual: settings.schedule ? undefined : true,
    nextRunAt: nextRun(settings.schedule, enabled),
    state: enabled ? (base.state === "running" ? "running" : "idle") : "disabled",
    lastRun: null,
    fileBackup: settings,
  };
}

/** Takes a form's input into a job's settings, as the appliance does: what a change leaves out stays. */
export function demoFileSettings(
  input: Partial<Omit<FileBackupJobInput, "name" | "description" | "enabled">>,
  world: { repositories: readonly Repository[]; agents: readonly WindowsAgent[] },
  previous?: FileBackupSettings,
): FileBackupSettings {
  const repositoryId = input.repositoryId ?? previous?.repository.id ?? null;
  const known = new Map(previous?.agents.map((agent) => [agent.id, agent]));
  return {
    agents:
      input.agentIds?.map(
        (id) =>
          known.get(id) ?? { id, name: world.agents.find((a) => a.id === id)?.hostname ?? null, lastResult: null },
      ) ??
      previous?.agents ??
      [],
    repository: { id: repositoryId, name: world.repositories.find((r) => r.id === repositoryId)?.name ?? null },
    paths: input.paths ?? previous?.paths ?? [],
    excludes: input.excludes ?? previous?.excludes ?? [],
    keep: input.keep ?? previous?.keep ?? 14,
    backupMode: input.backupMode ?? previous?.backupMode ?? "full",
    fullEveryDays: input.fullEveryDays ?? previous?.fullEveryDays ?? 0,
    schedule: input.schedule === undefined ? (previous?.schedule ?? null) : input.schedule,
  };
}

/** The settings once a run has stored a backup of every machine. */
export function demoFilesStored(settings: FileBackupSettings, at: string): FileBackupSettings {
  const stored = (index: number, last: FileBackupStored | null): FileBackupStored => {
    const type = last ? settings.backupMode : "full";
    const share = type === "full" ? 1 : 0.03;
    const bytes = Math.round((38 / (index + 1)) * GiB * share);
    return {
      at,
      name: `demo_${at.replace(/[-:]|\.\d+/g, "")}.tar`,
      type,
      sizeBytes: bytes,
      files: Math.round((184_213 / (index + 1)) * share),
      bytes,
      skipped: 0,
    };
  };
  return {
    ...settings,
    agents: settings.agents.map((agent, index) => ({ ...agent, lastResult: stored(index, agent.lastResult) })),
  };
}
