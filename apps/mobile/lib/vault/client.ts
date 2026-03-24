import { Directory, File, Paths } from "expo-file-system";

import {
  buildConflictPath,
  buildNotePath,
  computeFileId,
  computeOpaqueToken,
  computeSyncHash,
  createEmptyManifest,
  createNoteFrontmatter,
  createVaultBootstrap,
  createVaultVerifier,
  decryptVaultContent,
  encryptVaultContent,
  getNoteExcerpt,
  manifestEntryToRemote,
  manifestToKnownRevisionMap,
  normalizeRecoveryKey,
  normalizeVaultPath,
  parseMarkdownNote,
  serializeMarkdownNote,
  slugifyTitle,
  unlockVaultWithPassphrase,
  unlockVaultWithRecoveryKey,
  type ManifestEntry,
  type SyncPullItem,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushItem,
  type SyncPushRequest,
  type SyncPushResponse,
  type VaultManifest,
} from "@dol/shared";

import type {
  LocalVaultConfig,
  LocalVaultIndex,
  NoteDraft,
  NoteSummary,
  SaveNoteInput,
  SyncQueueItem,
  UnlockSecretKind,
  VaultBootstrapInput,
  VaultProvisionInput,
  VaultSnapshot,
} from "@/lib/vault/types";

const JSON_INDENT = 2;

function now() {
  return new Date().toISOString();
}

function getBuiltInRelayUrl() {
  return normalizeRelayUrl(process.env.EXPO_PUBLIC_SYNC_SERVER_URL);
}

function normalizeRelayUrl(value: string | null | undefined) {
  return (value ?? "").trim().replace(/\/+$/g, "");
}

function createLocalId(prefix: string) {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }

  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getVaultRoot() {
  return new Directory(Paths.document, "vault");
}

function getVaultPaths() {
  const root = getVaultRoot();
  const meta = new Directory(root, ".dol");

  return {
    root,
    notes: new Directory(root, "notes"),
    assets: new Directory(root, "assets"),
    meta,
    config: new File(meta, "config.json"),
    manifest: new File(meta, "manifest.json"),
    index: new File(meta, "index.json"),
  };
}

function getRelativeFile(relativePath: string) {
  const normalized = normalizeVaultPath(relativePath);
  return new File(getVaultRoot(), ...normalized.split("/"));
}

function hasRelayUrl(config: LocalVaultConfig) {
  return normalizeRelayUrl(config.relayUrl).length > 0;
}

function hasDeviceSession(config: LocalVaultConfig): config is LocalVaultConfig & {
  deviceId: string;
  deviceToken: string;
} {
  return Boolean(config.deviceId && config.deviceToken);
}

function requireDeviceSession(config: LocalVaultConfig) {
  if (!hasDeviceSession(config)) {
    throw new Error("This vault is not connected to a relay yet.");
  }

  return {
    deviceId: config.deviceId,
    deviceToken: config.deviceToken,
  };
}

function createEmptyIndex(): LocalVaultIndex {
  return {
    version: 1,
    notes: [],
    queue: [],
    lastSyncAt: null,
    lastError: null,
  };
}

async function ensureVaultLayout() {
  const paths = getVaultPaths();

  if (!paths.root.exists) {
    paths.root.create({ intermediates: true });
  }

  if (!paths.notes.exists) {
    paths.notes.create({ intermediates: true });
  }

  if (!paths.assets.exists) {
    paths.assets.create({ intermediates: true });
  }

  if (!paths.meta.exists) {
    paths.meta.create({ intermediates: true });
  }

  return paths;
}

async function readJsonFile<T>(file: File, fallback: T) {
  if (!file.exists) {
    return fallback;
  }

  const raw = await file.text();

  if (!raw.trim()) {
    return fallback;
  }

  return JSON.parse(raw) as T;
}

async function writeJsonFile(file: File, value: unknown) {
  file.create({ intermediates: true, overwrite: true });
  file.write(JSON.stringify(value, null, JSON_INDENT));
}

async function writeTextFile(file: File, value: string) {
  file.create({ intermediates: true, overwrite: true });
  file.write(value);
}

function sortNotes(notes: NoteSummary[]) {
  return [...notes].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function upsertQueue(index: LocalVaultIndex, item: SyncQueueItem) {
  const nextQueue = index.queue.filter((queueItem) => queueItem.fileId !== item.fileId);
  nextQueue.push(item);
  index.queue = nextQueue.sort((left, right) => left.queuedAt.localeCompare(right.queuedAt));
}

function clearQueueItem(index: LocalVaultIndex, fileId: string) {
  index.queue = index.queue.filter((item) => item.fileId !== fileId);
}

function upsertSummary(index: LocalVaultIndex, summary: NoteSummary) {
  index.notes = sortNotes([...index.notes.filter((item) => item.noteId !== summary.noteId), summary]);
}

function removeSummary(index: LocalVaultIndex, noteId: string) {
  index.notes = index.notes.filter((summary) => summary.noteId !== noteId);
}

function summaryFromDraft(draft: NoteDraft, path: string, fileId: string, revision: number): NoteSummary {
  return {
    noteId: draft.frontmatter.id,
    title: draft.frontmatter.title,
    slug: draft.frontmatter.slug,
    path,
    tags: draft.frontmatter.tags,
    createdAt: draft.frontmatter.createdAt,
    updatedAt: draft.frontmatter.updatedAt,
    excerpt: getNoteExcerpt(draft.body),
    fileId,
    revision,
  };
}

function normalizeStoredConfig(config: LocalVaultConfig | null) {
  if (!config) {
    return null;
  }

  return {
    ...config,
    userId: config.userId ?? null,
    deviceId: config.deviceId ?? null,
    deviceToken: config.deviceToken ?? null,
    relayUrl: normalizeRelayUrl(config.relayUrl || getBuiltInRelayUrl()),
    passphraseVerifier: config.passphraseVerifier ?? null,
    recoveryVerifier: config.recoveryVerifier ?? null,
    relayProvisionedAt:
      config.relayProvisionedAt ?? (config.deviceId && config.deviceToken && config.relayUrl ? config.createdAt : null),
  } satisfies LocalVaultConfig;
}

function buildConfigFromBootstrap(
  input: VaultBootstrapInput,
  vaultId: string,
  bootstrap: Awaited<ReturnType<typeof createVaultBootstrap>>,
  response?: {
    userId: string;
    vaultId: string;
    deviceId: string;
    deviceToken: string;
    serverTime: string;
  },
): LocalVaultConfig {
  const createdAt = response?.serverTime ?? now();

  return {
    version: 1,
    userId: response?.userId ?? null,
    vaultId: response?.vaultId ?? vaultId,
    displayName: input.displayName.trim() || "DOL user",
    deviceId: response?.deviceId ?? null,
    deviceName: input.deviceName.trim() || "Primary device",
    deviceToken: response?.deviceToken ?? null,
    relayUrl: normalizeRelayUrl(input.relayUrl || getBuiltInRelayUrl()),
    passphraseVerifier: bootstrap.passphraseVerifier,
    recoveryVerifier: bootstrap.recoveryVerifier,
    relayProvisionedAt: response?.serverTime ?? null,
    wrappedKeys: bootstrap.wrappedKeys,
    createdAt,
  };
}

async function persistSnapshot(config: LocalVaultConfig, manifest: VaultManifest, index: LocalVaultIndex) {
  const paths = await ensureVaultLayout();
  await Promise.all([
    writeJsonFile(paths.config, config),
    writeJsonFile(paths.manifest, manifest),
    writeJsonFile(paths.index, index),
  ]);
}

export async function loadVaultSnapshot(): Promise<VaultSnapshot> {
  const paths = await ensureVaultLayout();
  const config = normalizeStoredConfig(await readJsonFile<LocalVaultConfig | null>(paths.config, null));

  if (!config) {
    return {
      config: null,
      manifest: null,
      index: null,
    };
  }

  return {
    config,
    manifest: await readJsonFile<VaultManifest>(paths.manifest, createEmptyManifest(config.vaultId)),
    index: await readJsonFile<LocalVaultIndex>(paths.index, createEmptyIndex()),
  };
}

export async function unlockMasterKey(config: LocalVaultConfig, secret: string, secretKind: UnlockSecretKind) {
  if (secretKind === "recovery") {
    return unlockVaultWithRecoveryKey(config.wrappedKeys, secret);
  }

  return unlockVaultWithPassphrase(config.wrappedKeys, secret);
}

async function createWelcomeNote(config: LocalVaultConfig, masterKey: string, manifest: VaultManifest, index: LocalVaultIndex) {
  return saveNoteLocally(
    config,
    masterKey,
    manifest,
    index,
    {
      title: "Welcome to DOL",
      body: [
        "# Welcome to DOL",
        "",
        "Your notes live as local markdown files inside the vault.",
        "",
        "- Edit notes offline",
        "- Sync encrypted blobs through the relay",
        "- Keep the recovery key somewhere safe",
      ].join("\n"),
      tags: ["welcome", "local-first"],
    },
  );
}

async function bootstrapRelayVault(config: LocalVaultConfig) {
  const relayUrl = normalizeRelayUrl(config.relayUrl);

  if (!relayUrl) {
    throw new Error("Add a relay URL before enabling sync.");
  }

  if (!config.passphraseVerifier || !config.recoveryVerifier) {
    throw new Error("This local vault is missing the verifiers needed to enable sync.");
  }

  const response = await fetch(`${relayUrl}/api/v1/vault/bootstrap`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      vaultId: config.vaultId,
      displayName: config.displayName,
      deviceName: config.deviceName,
      passphraseVerifier: config.passphraseVerifier,
      recoveryVerifier: config.recoveryVerifier,
      wrappedKeys: config.wrappedKeys,
    }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "Vault bootstrap failed." }));
    const message = error.error ?? "Vault bootstrap failed.";

    if (response.status === 409) {
      throw new Error(`${message} Use "Restore from sync" if this account vault already exists on the relay.`);
    }

    throw new Error(message);
  }

  const payload = (await response.json()) as {
    userId: string;
    vaultId: string;
    deviceId: string;
    deviceToken: string;
    serverTime: string;
  };

  return {
    ...config,
    userId: payload.userId,
    vaultId: payload.vaultId,
    deviceId: payload.deviceId,
    deviceToken: payload.deviceToken,
    relayUrl,
    relayProvisionedAt: payload.serverTime,
  } satisfies LocalVaultConfig;
}

export async function bootstrapVault(input: VaultBootstrapInput) {
  const vaultId = createLocalId("vault");
  const bootstrap = await createVaultBootstrap(vaultId, input.passphrase);
  let config = buildConfigFromBootstrap(input, vaultId, bootstrap);
  let warning: string | null = null;

  if (hasRelayUrl(config)) {
    try {
      config = await bootstrapRelayVault(config);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to connect the relay right now.";
      warning = `Local vault created. Sync is still offline: ${message}`;
    }
  }

  const manifest = createEmptyManifest(config.vaultId);
  const index = createEmptyIndex();

  await createWelcomeNote(config, bootstrap.masterKey, manifest, index);
  await persistSnapshot(config, manifest, index);

  return {
    config,
    manifest,
    index,
    masterKey: bootstrap.masterKey,
    recoveryKey: bootstrap.recoveryKey,
    warning,
  };
}

async function provisionPull(input: VaultProvisionInput) {
  const relayUrl = normalizeRelayUrl(input.relayUrl || getBuiltInRelayUrl());

  if (!relayUrl) {
    throw new Error("Add a relay URL before connecting this device.");
  }

  const secret =
    input.secretKind === "recovery" ? normalizeRecoveryKey(input.secret) : input.secret;
  const response = await fetch(`${relayUrl}/api/v1/sync/pull`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      mode: "provision",
      vaultId: input.vaultId,
      deviceName: input.deviceName,
      verifierKind: input.secretKind,
      verifier: await createVaultVerifier(input.vaultId, secret),
      knownManifest: {},
    } satisfies SyncPullRequest),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "Vault provisioning failed." }));
    throw new Error(error.error ?? "Vault provisioning failed.");
  }

  return (await response.json()) as SyncPullResponse;
}

export async function provisionVault(input: VaultProvisionInput) {
  const payload = await provisionPull(input);

  if (!payload.wrappedKeys || !payload.provisionedDevice) {
    throw new Error("Provisioning did not return vault keys or device credentials.");
  }

  const verifier = await createVaultVerifier(
    input.vaultId,
    input.secretKind === "recovery" ? normalizeRecoveryKey(input.secret) : input.secret,
  );

  const config: LocalVaultConfig = {
    version: 1,
    userId: null,
    vaultId: input.vaultId,
    displayName: "DOL user",
    deviceId: payload.provisionedDevice.deviceId,
    deviceName: payload.provisionedDevice.deviceName,
    deviceToken: payload.provisionedDevice.deviceToken,
    relayUrl: normalizeRelayUrl(input.relayUrl || getBuiltInRelayUrl()),
    passphraseVerifier: input.secretKind === "passphrase" ? verifier : null,
    recoveryVerifier: input.secretKind === "recovery" ? verifier : null,
    relayProvisionedAt: payload.serverTime,
    wrappedKeys: payload.wrappedKeys,
    createdAt: payload.serverTime,
  };

  const masterKey = await unlockMasterKey(config, input.secret, input.secretKind);
  const manifest = createEmptyManifest(input.vaultId);
  const index = createEmptyIndex();

  for (const item of payload.items) {
    await applyRemoteItem(config, masterKey, manifest, index, item);
  }

  await persistSnapshot(config, manifest, index);

  return {
    config,
    manifest,
    index,
    masterKey,
  };
}

export async function loadNoteDraft(noteId: string, index: LocalVaultIndex) {
  const summary = index.notes.find((note) => note.noteId === noteId);

  if (!summary) {
    throw new Error("Note not found.");
  }

  const file = getRelativeFile(summary.path);

  if (!file.exists) {
    throw new Error("Local note file is missing.");
  }

  const markdown = await file.text();
  return parseMarkdownNote(markdown);
}

export async function saveNoteLocally(
  config: LocalVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: LocalVaultIndex,
  input: SaveNoteInput,
) {
  const existingSummary = input.noteId ? index.notes.find((note) => note.noteId === input.noteId) : undefined;
  const existingEntry = existingSummary ? manifest.entries[existingSummary.fileId] : undefined;
  const draftTimestamp = now();
  const noteId = existingSummary?.noteId ?? createLocalId("note");
  const slug = existingSummary?.slug ?? slugifyTitle(input.title);
  const path = existingSummary?.path ?? buildNotePath({ id: noteId, slug });
  const frontmatter = createNoteFrontmatter({
    id: noteId,
    title: input.title,
    slug,
    path,
    createdAt: existingSummary?.createdAt ?? draftTimestamp,
    updatedAt: draftTimestamp,
    tags: input.tags,
  });
  const markdown = serializeMarkdownNote(frontmatter, input.body);
  const fileId = existingSummary?.fileId ?? (await computeFileId(masterKey, path));
  const syncHash = await computeSyncHash(masterKey, markdown);
  const entry: ManifestEntry = {
    fileId,
    path,
    syncHash,
    revision: existingEntry?.revision ?? 0,
    updatedAt: frontmatter.updatedAt,
    isDeleted: false,
    entityType: "note",
    size: new TextEncoder().encode(markdown).length,
  };

  await writeTextFile(getRelativeFile(path), markdown);

  manifest.entries[fileId] = entry;
  manifest.updatedAt = draftTimestamp;

  upsertSummary(index, summaryFromDraft({ frontmatter, body: input.body }, path, fileId, entry.revision));
  upsertQueue(index, {
    fileId,
    operation: "upsert",
    baseRevision: existingEntry?.revision ? existingEntry.revision : null,
    queuedAt: draftTimestamp,
  });
  index.lastError = null;

  await persistSnapshot(config, manifest, index);

  return frontmatter.id;
}

export async function deleteNoteLocally(
  config: LocalVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: LocalVaultIndex,
  noteId: string,
) {
  const summary = index.notes.find((note) => note.noteId === noteId);

  if (!summary) {
    return;
  }

  const existingEntry = manifest.entries[summary.fileId];
  const deletedAt = now();
  const file = getRelativeFile(summary.path);

  if (file.exists) {
    file.delete();
  }

  manifest.entries[summary.fileId] = {
    fileId: summary.fileId,
    path: summary.path,
    syncHash: await computeOpaqueToken(masterKey, "delete-hash", `${summary.path}:${deletedAt}`),
    revision: existingEntry?.revision ?? 0,
    updatedAt: deletedAt,
    isDeleted: true,
    entityType: "note",
    size: 0,
  };
  manifest.updatedAt = deletedAt;

  removeSummary(index, noteId);
  upsertQueue(index, {
    fileId: summary.fileId,
    operation: "delete",
    baseRevision: existingEntry?.revision ? existingEntry.revision : null,
    queuedAt: deletedAt,
  });
  index.lastError = null;

  await persistSnapshot(config, manifest, index);
}

async function writeImportedNote(
  config: LocalVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: LocalVaultIndex,
  markdown: string,
  remoteItem: SyncPullItem,
) {
  const parsed = parseMarkdownNote(markdown);
  const path = parsed.frontmatter.path;
  const computedFileId = await computeFileId(masterKey, path);

  if (computedFileId !== remoteItem.fileId) {
    throw new Error("Remote fileId does not match the decrypted note path.");
  }

  const fileId = remoteItem.fileId;
  const file = getRelativeFile(path);

  await writeTextFile(file, markdown);

  manifest.entries[fileId] = {
    fileId,
    path,
    syncHash: remoteItem.manifest.syncHash,
    revision: remoteItem.manifest.revision,
    updatedAt: remoteItem.manifest.updatedAt,
    isDeleted: false,
    entityType: "note",
    size: remoteItem.manifest.size,
  };
  upsertSummary(index, summaryFromDraft(parsed, path, fileId, remoteItem.manifest.revision));
  clearQueueItem(index, fileId);
  index.lastError = null;
  await persistSnapshot(config, manifest, index);
}

async function createConflictCopy(
  config: LocalVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: LocalVaultIndex,
  markdown: string,
  remoteItem: SyncPullItem,
) {
  const remoteDraft = parseMarkdownNote(markdown);
  const conflictId = createLocalId("note");
  const conflictPath = buildConflictPath(
    {
      id: conflictId,
      slug: remoteDraft.frontmatter.slug,
    },
    remoteItem.manifest.updatedByDevice,
    remoteItem.manifest.updatedAt,
  );
  const conflictDraft: NoteDraft = {
    frontmatter: createNoteFrontmatter({
      id: conflictId,
      title: `${remoteDraft.frontmatter.title} (Conflict copy)`,
      slug: `${remoteDraft.frontmatter.slug}-conflict`,
      path: conflictPath,
      createdAt: now(),
      updatedAt: now(),
      tags: [...remoteDraft.frontmatter.tags, "conflict"],
    }),
    body: remoteDraft.body,
  };
  const conflictMarkdown = serializeMarkdownNote(conflictDraft.frontmatter, conflictDraft.body);
  const fileId = await computeFileId(masterKey, conflictDraft.frontmatter.path);
  const syncHash = await computeSyncHash(masterKey, conflictMarkdown);

  await writeTextFile(getRelativeFile(conflictDraft.frontmatter.path), conflictMarkdown);

  manifest.entries[fileId] = {
    fileId,
    path: conflictDraft.frontmatter.path,
    syncHash,
    revision: 0,
    updatedAt: conflictDraft.frontmatter.updatedAt,
    isDeleted: false,
    entityType: "note",
    size: new TextEncoder().encode(conflictMarkdown).length,
  };
  upsertSummary(index, summaryFromDraft(conflictDraft, conflictDraft.frontmatter.path, fileId, 0));
  upsertQueue(index, {
    fileId,
    operation: "upsert",
    baseRevision: null,
    queuedAt: conflictDraft.frontmatter.updatedAt,
  });
}

async function applyConflict(
  config: LocalVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: LocalVaultIndex,
  localEntry: ManifestEntry,
  remoteItem: SyncPullItem,
) {
  if (remoteItem.blob) {
    const remoteMarkdown = await decryptVaultContent(masterKey, remoteItem.blob);
    await createConflictCopy(config, masterKey, manifest, index, remoteMarkdown, remoteItem);
  }

  manifest.entries[localEntry.fileId] = {
    ...localEntry,
    revision: remoteItem.manifest.revision,
  };

  const queueItem = index.queue.find((item) => item.fileId === localEntry.fileId);

  if (queueItem) {
    queueItem.baseRevision = remoteItem.manifest.revision;
    queueItem.queuedAt = now();
  }
}

async function applyRemoteItem(
  config: LocalVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: LocalVaultIndex,
  remoteItem: SyncPullItem,
) {
  const localEntry = manifest.entries[remoteItem.fileId];
  const localQueueItem = index.queue.find((item) => item.fileId === remoteItem.fileId);

  if (localEntry && localQueueItem) {
    await applyConflict(config, masterKey, manifest, index, localEntry, remoteItem);
    return;
  }

  if (remoteItem.manifest.isDeleted) {
    if (localEntry?.path) {
      const localFile = getRelativeFile(localEntry.path);

      if (localFile.exists) {
        localFile.delete();
      }

      const localSummary = index.notes.find((note) => note.fileId === localEntry.fileId);

      if (localSummary) {
        removeSummary(index, localSummary.noteId);
      }

      manifest.entries[localEntry.fileId] = {
        ...localEntry,
        revision: remoteItem.manifest.revision,
        syncHash: remoteItem.manifest.syncHash,
        updatedAt: remoteItem.manifest.updatedAt,
        isDeleted: true,
        size: 0,
      };
    }

    clearQueueItem(index, remoteItem.fileId);
    index.lastError = null;
    return;
  }

  if (!remoteItem.blob) {
    throw new Error("Remote item is missing the encrypted blob.");
  }

  const markdown = await decryptVaultContent(masterKey, remoteItem.blob);
  await writeImportedNote(config, masterKey, manifest, index, markdown, remoteItem);
}

async function buildPushItems(
  config: LocalVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: LocalVaultIndex,
) {
  const { deviceId } = requireDeviceSession(config);
  const items: SyncPushItem[] = [];

  for (const queueItem of index.queue) {
    const entry = manifest.entries[queueItem.fileId];

    if (!entry) {
      continue;
    }

    let blob: SyncPushItem["blob"] = null;

    if (!entry.isDeleted) {
      const file = getRelativeFile(entry.path);

      if (!file.exists) {
        throw new Error(`Local file for ${entry.path} is missing.`);
      }

      const markdown = await file.text();
      blob = await encryptVaultContent(masterKey, markdown);
    }

    items.push({
      fileId: entry.fileId,
      baseRevision: queueItem.baseRevision,
      manifest: manifestEntryToRemote(entry, deviceId),
      blob,
    });
  }

  return items;
}

async function pushQueue(
  config: LocalVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: LocalVaultIndex,
) {
  const { deviceId, deviceToken } = requireDeviceSession(config);
  const items = await buildPushItems(config, masterKey, manifest, index);

  if (items.length === 0) {
    return {
      acceptedCount: 0,
      conflictCount: 0,
    };
  }

  const response = await fetch(`${config.relayUrl}/api/v1/sync/push`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      mode: "device",
      vaultId: config.vaultId,
      deviceId,
      deviceToken,
      items,
    } satisfies SyncPushRequest),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "Push sync failed." }));
    throw new Error(error.error ?? "Push sync failed.");
  }

  const payload = (await response.json()) as SyncPushResponse;
  let acceptedCount = 0;
  let conflictCount = 0;

  for (const accepted of payload.accepted) {
    const entry = manifest.entries[accepted.fileId];

    if (!entry) {
      continue;
    }

    manifest.entries[accepted.fileId] = {
      ...entry,
      revision: accepted.manifest.revision,
      updatedAt: accepted.manifest.updatedAt,
      syncHash: accepted.manifest.syncHash,
      size: accepted.manifest.size,
    };

    const summary = index.notes.find((note) => note.fileId === accepted.fileId);

    if (summary) {
      summary.revision = accepted.manifest.revision;
      summary.updatedAt = accepted.manifest.updatedAt;
    }

    clearQueueItem(index, accepted.fileId);
    acceptedCount += 1;
  }

  for (const conflict of payload.conflicts) {
    const localEntry = manifest.entries[conflict.fileId];

    if (localEntry) {
      await applyConflict(config, masterKey, manifest, index, localEntry, conflict.remote);
      conflictCount += 1;
    }
  }

  return {
    acceptedCount,
    conflictCount,
  };
}

export async function syncVault(config: LocalVaultConfig, masterKey: string, manifest: VaultManifest, index: LocalVaultIndex) {
  const MAX_PUSH_PASSES = 3;
  const relayUrl = normalizeRelayUrl(config.relayUrl);

  if (!relayUrl) {
    throw new Error("Add a relay URL in the Sync tab before syncing. Your local vault already works offline.");
  }

  let syncedConfig = {
    ...config,
    relayUrl,
  } satisfies LocalVaultConfig;

  if (!hasDeviceSession(syncedConfig)) {
    syncedConfig = await bootstrapRelayVault(syncedConfig);
    await persistSnapshot(syncedConfig, manifest, index);
  }

  const { deviceId, deviceToken } = requireDeviceSession(syncedConfig);
  const pullResponse = await fetch(`${syncedConfig.relayUrl}/api/v1/sync/pull`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      mode: "device",
      vaultId: syncedConfig.vaultId,
      deviceId,
      deviceToken,
      knownManifest: manifestToKnownRevisionMap(manifest),
    } satisfies SyncPullRequest),
  });

  if (!pullResponse.ok) {
    const error = await pullResponse.json().catch(() => ({ error: "Pull sync failed." }));
    throw new Error(error.error ?? "Pull sync failed.");
  }

  const pullPayload = (await pullResponse.json()) as {
    items: SyncPullItem[];
    serverTime: string;
  };

  for (const item of pullPayload.items) {
    await applyRemoteItem(syncedConfig, masterKey, manifest, index, item);
  }

  for (let attempt = 0; attempt < MAX_PUSH_PASSES; attempt += 1) {
    if (index.queue.length === 0) {
      break;
    }

    const result = await pushQueue(syncedConfig, masterKey, manifest, index);

    if (result.conflictCount === 0) {
      break;
    }
  }

  index.lastSyncAt = now();
  index.lastError = null;
  manifest.updatedAt = index.lastSyncAt;
  await persistSnapshot(syncedConfig, manifest, index);

  return syncedConfig;
}

export async function updateRelayUrl(config: LocalVaultConfig, manifest: VaultManifest, index: LocalVaultIndex, relayUrl: string) {
  const nextConfig: LocalVaultConfig = {
    ...config,
    relayUrl: normalizeRelayUrl(relayUrl || getBuiltInRelayUrl()),
  };
  await persistSnapshot(nextConfig, manifest, index);
  return nextConfig;
}
