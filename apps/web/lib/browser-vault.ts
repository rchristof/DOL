import {
  buildConflictPath,
  buildNotePath,
  createEmptyManifest,
  createNoteFrontmatter,
  getNoteExcerpt,
  manifestEntryToRemote,
  manifestToKnownRevisionMap,
  parseMarkdownNote,
  serializeMarkdownNote,
  slugifyTitle,
} from "@dol/shared/markdown";
import {
  computeFileId,
  computeOpaqueToken,
  computeSyncHash,
  createVaultBootstrap,
  createVaultVerifier,
  decryptVaultContent,
  encryptVaultContent,
  normalizeRecoveryKey,
  unlockVaultWithPassphrase,
  unlockVaultWithRecoveryKey,
} from "@dol/shared/crypto-web";
import type {
  ManifestEntry,
  SyncPullItem,
  SyncPullRequest,
  SyncPullResponse,
  SyncPushItem,
  SyncPushRequest,
  SyncPushResponse,
  VaultManifest,
  WrappedVaultKeys,
} from "@dol/shared/types";

const LEGACY_STORAGE_KEYS = {
  config: "dol.web.config",
  manifest: "dol.web.manifest",
  index: "dol.web.index",
  notes: "dol.web.notes",
} as const;

type UnlockSecretKind = "passphrase" | "recovery";

export interface BrowserVaultConfig {
  version: 1;
  userId: string | null;
  vaultId: string;
  displayName: string;
  deviceId: string | null;
  deviceName: string;
  deviceToken: string | null;
  relayUrl: string;
  passphraseVerifier: string | null;
  recoveryVerifier: string | null;
  relayProvisionedAt: string | null;
  wrappedKeys: WrappedVaultKeys;
  createdAt: string;
}

export interface BrowserNoteSummary {
  noteId: string;
  title: string;
  slug: string;
  path: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  excerpt: string;
  fileId: string;
  revision: number;
}

interface SyncQueueItem {
  fileId: string;
  operation: "upsert" | "delete";
  baseRevision: number | null;
  queuedAt: string;
}

export interface BrowserVaultIndex {
  version: 1;
  notes: BrowserNoteSummary[];
  queue: SyncQueueItem[];
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface BrowserNoteDraft {
  frontmatter: ReturnType<typeof createNoteFrontmatter>;
  body: string;
}

export interface BrowserVaultSnapshot {
  config: BrowserVaultConfig | null;
  manifest: VaultManifest | null;
  index: BrowserVaultIndex | null;
  noteFiles: Record<string, string>;
}

export interface BrowserVaultBootstrapInput {
  displayName: string;
  deviceName: string;
  passphrase: string;
  userId?: string | null;
  accessToken?: string | null;
}

export interface BrowserVaultProvisionInput {
  deviceName: string;
  secret: string;
  secretKind: UnlockSecretKind;
  vaultId?: string | null;
  userId?: string | null;
  displayName?: string | null;
  accessToken?: string | null;
}

export interface BrowserSaveNoteInput {
  noteId?: string;
  title: string;
  body: string;
  tags: string[];
}

export interface BrowserVaultAccountSession {
  userId: string | null;
  email: string | null;
  vaultId: string | null;
  displayName: string | null;
  createdAt: string | null;
}

function now() {
  return new Date().toISOString();
}

function getBuiltInRelayUrl() {
  return (process.env.NEXT_PUBLIC_SYNC_SERVER_URL ?? "").trim().replace(/\/+$/g, "");
}

function buildApiUrl(relayUrl: string, path: string) {
  return relayUrl ? `${relayUrl}${path}` : path;
}

function normalizeStorageScope(userId?: string | null) {
  const trimmed = userId?.trim();

  if (!trimmed) {
    return null;
  }

  return trimmed.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function getStorageKeys(userId?: string | null) {
  const scope = normalizeStorageScope(userId);

  if (!scope) {
    return LEGACY_STORAGE_KEYS;
  }

  return {
    config: `dol.web.${scope}.config`,
    manifest: `dol.web.${scope}.manifest`,
    index: `dol.web.${scope}.index`,
    notes: `dol.web.${scope}.notes`,
  } as const;
}

function getStorage() {
  if (typeof window === "undefined" || !window.localStorage) {
    throw new Error("Browser storage is not available in this runtime.");
  }

  return window.localStorage;
}

function createLocalId(prefix: string) {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }

  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function loadBrowserVaultAccountSession(accessToken: string): Promise<BrowserVaultAccountSession> {
  const response = await fetch(buildApiUrl(getBuiltInRelayUrl(), "/api/v1/vault/session"), {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "Unable to load the account vault session." }));
    throw new Error(error.error ?? "Unable to load the account vault session.");
  }

  const payload = (await response.json()) as BrowserVaultAccountSession;

  if (!payload.userId) {
    throw new Error(
      "Supabase login is available in the browser, but the web server is missing SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY.",
    );
  }

  return payload;
}

function createEmptyIndex(): BrowserVaultIndex {
  return {
    version: 1,
    notes: [],
    queue: [],
    lastSyncAt: null,
    lastError: null,
  };
}

function readStorageJson<T>(key: string, fallback: T) {
  const storage = getStorage();
  const raw = storage.getItem(key);

  if (!raw?.trim()) {
    return fallback;
  }

  return JSON.parse(raw) as T;
}

function writeStorageJson(key: string, value: unknown) {
  const storage = getStorage();
  storage.setItem(key, JSON.stringify(value));
}

function sortNotes(notes: BrowserNoteSummary[]) {
  return [...notes].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function upsertQueue(index: BrowserVaultIndex, item: SyncQueueItem) {
  const nextQueue = index.queue.filter((queueItem) => queueItem.fileId !== item.fileId);
  nextQueue.push(item);
  index.queue = nextQueue.sort((left, right) => left.queuedAt.localeCompare(right.queuedAt));
}

function clearQueueItem(index: BrowserVaultIndex, fileId: string) {
  index.queue = index.queue.filter((item) => item.fileId !== fileId);
}

function upsertSummary(index: BrowserVaultIndex, summary: BrowserNoteSummary) {
  index.notes = sortNotes([...index.notes.filter((item) => item.noteId !== summary.noteId), summary]);
}

function removeSummary(index: BrowserVaultIndex, noteId: string) {
  index.notes = index.notes.filter((summary) => summary.noteId !== noteId);
}

function summaryFromDraft(
  draft: BrowserNoteDraft,
  path: string,
  fileId: string,
  revision: number,
): BrowserNoteSummary {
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

function normalizeStoredConfig(config: BrowserVaultConfig | null) {
  if (!config) {
    return null;
  }

  return {
    ...config,
    userId: config.userId ?? null,
    deviceId: config.deviceId ?? null,
    deviceToken: config.deviceToken ?? null,
    relayUrl: (config.relayUrl || getBuiltInRelayUrl()).trim().replace(/\/+$/g, ""),
    passphraseVerifier: config.passphraseVerifier ?? null,
    recoveryVerifier: config.recoveryVerifier ?? null,
    relayProvisionedAt:
      config.relayProvisionedAt ?? (config.deviceId && config.deviceToken ? config.createdAt : null),
  } satisfies BrowserVaultConfig;
}

function buildConfigFromBootstrap(
  input: BrowserVaultBootstrapInput,
  vaultId: string,
  bootstrap: Awaited<ReturnType<typeof createVaultBootstrap>>,
  response?: {
    userId: string;
    vaultId: string;
    deviceId: string;
    deviceToken: string;
    serverTime: string;
  },
  options?: {
    userId?: string | null;
  },
): BrowserVaultConfig {
  const createdAt = response?.serverTime ?? now();

  return {
    version: 1,
    userId: response?.userId ?? options?.userId ?? null,
    vaultId: response?.vaultId ?? vaultId,
    displayName: input.displayName.trim() || "DOL user",
    deviceId: response?.deviceId ?? null,
    deviceName: input.deviceName.trim() || "This browser",
    deviceToken: response?.deviceToken ?? null,
    relayUrl: getBuiltInRelayUrl(),
    passphraseVerifier: bootstrap.passphraseVerifier,
    recoveryVerifier: bootstrap.recoveryVerifier,
    relayProvisionedAt: response?.serverTime ?? null,
    wrappedKeys: bootstrap.wrappedKeys,
    createdAt,
  };
}

function requireDeviceSession(config: BrowserVaultConfig) {
  if (!config.deviceId || !config.deviceToken) {
    throw new Error("This browser vault is not connected to sync yet.");
  }

  return {
    deviceId: config.deviceId,
    deviceToken: config.deviceToken,
  };
}

function persistSnapshot(
  config: BrowserVaultConfig,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
) {
  const storageKeys = getStorageKeys(config.userId);
  writeStorageJson(storageKeys.config, config);
  writeStorageJson(storageKeys.manifest, manifest);
  writeStorageJson(storageKeys.index, index);
  writeStorageJson(storageKeys.notes, noteFiles);
}

export function loadBrowserVaultSnapshot(userId?: string | null): BrowserVaultSnapshot {
  const storageKeys = getStorageKeys(userId);
  let config = normalizeStoredConfig(readStorageJson<BrowserVaultConfig | null>(storageKeys.config, null));
  let noteFiles = readStorageJson<Record<string, string>>(storageKeys.notes, {});

  if (!config && userId) {
    const legacyConfig = normalizeStoredConfig(readStorageJson<BrowserVaultConfig | null>(LEGACY_STORAGE_KEYS.config, null));

    if (legacyConfig && (!legacyConfig.userId || legacyConfig.userId === userId)) {
      config = {
        ...legacyConfig,
        userId,
      };
      noteFiles = readStorageJson<Record<string, string>>(LEGACY_STORAGE_KEYS.notes, {});
      writeStorageJson(storageKeys.config, config);
      writeStorageJson(
        storageKeys.manifest,
        readStorageJson<VaultManifest>(LEGACY_STORAGE_KEYS.manifest, createEmptyManifest(config.vaultId)),
      );
      writeStorageJson(storageKeys.index, readStorageJson<BrowserVaultIndex>(LEGACY_STORAGE_KEYS.index, createEmptyIndex()));
      writeStorageJson(storageKeys.notes, noteFiles);
    }
  }

  if (!config) {
    return {
      config: null,
      manifest: null,
      index: null,
      noteFiles,
    };
  }

  return {
    config,
    manifest: readStorageJson<VaultManifest>(storageKeys.manifest, createEmptyManifest(config.vaultId)),
    index: readStorageJson<BrowserVaultIndex>(storageKeys.index, createEmptyIndex()),
    noteFiles,
  };
}

export async function unlockBrowserVaultKey(
  config: BrowserVaultConfig,
  secret: string,
  secretKind: UnlockSecretKind,
) {
  if (secretKind === "recovery") {
    return unlockVaultWithRecoveryKey(config.wrappedKeys, secret);
  }

  return unlockVaultWithPassphrase(config.wrappedKeys, secret);
}

async function bootstrapRelayVault(config: BrowserVaultConfig, accessToken?: string | null) {
  const response = await fetch(buildApiUrl(config.relayUrl, "/api/v1/vault/bootstrap"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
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
      throw new Error(`${message} Restore this account vault on this browser instead.`);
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
    relayProvisionedAt: payload.serverTime,
  } satisfies BrowserVaultConfig;
}

async function provisionPull(input: BrowserVaultProvisionInput, vaultId: string) {
  const secret = input.secretKind === "recovery" ? normalizeRecoveryKey(input.secret) : input.secret;
  const response = await fetch(buildApiUrl(getBuiltInRelayUrl(), "/api/v1/sync/pull"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(input.accessToken ? { Authorization: `Bearer ${input.accessToken}` } : {}),
    },
    body: JSON.stringify({
      mode: "provision",
      vaultId,
      deviceName: input.deviceName,
      verifierKind: input.secretKind,
      verifier: await createVaultVerifier(vaultId, secret),
      knownManifest: {},
    } satisfies SyncPullRequest),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "Vault provisioning failed." }));
    throw new Error(error.error ?? "Vault provisioning failed.");
  }

  return (await response.json()) as SyncPullResponse;
}

export async function bootstrapBrowserVault(input: BrowserVaultBootstrapInput) {
  const vaultId = createLocalId("vault");
  const bootstrap = await createVaultBootstrap(vaultId, input.passphrase);
  let config = buildConfigFromBootstrap(input, vaultId, bootstrap, undefined, {
    userId: input.userId ?? null,
  });
  let warning: string | null = null;

  try {
    config = await bootstrapRelayVault(config, input.accessToken);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to connect the sync server right now.";
    warning = `Browser vault created locally. Sync is offline for now: ${message}`;
  }

  const manifest = createEmptyManifest(config.vaultId);
  const index = createEmptyIndex();
  const noteFiles: Record<string, string> = {};
  const welcomeNoteId = await saveNoteLocally(config, bootstrap.masterKey, manifest, index, noteFiles, {
    title: "Welcome to DOL",
    body: [
      "# Welcome to DOL",
      "",
      "This browser vault stores canonical markdown locally.",
      "",
      "- Edit notes in the browser",
      "- Sync encrypted blobs through the relay",
      "- Keep the recovery key somewhere safe",
    ].join("\n"),
      tags: ["welcome", "web"],
  });

  return {
    config,
    manifest,
    index,
    noteFiles,
    masterKey: bootstrap.masterKey,
    recoveryKey: bootstrap.recoveryKey,
    selectedNoteId: welcomeNoteId,
    warning,
  };
}

export async function provisionBrowserVault(input: BrowserVaultProvisionInput) {
  let vaultId = input.vaultId?.trim() ?? null;
  let accountSession: BrowserVaultAccountSession | null = null;

  if (input.accessToken) {
    accountSession = await loadBrowserVaultAccountSession(input.accessToken);
    vaultId = vaultId ?? accountSession.vaultId;
  }

  if (!vaultId) {
    throw new Error("This account does not have a synced vault yet.");
  }

  const payload = await provisionPull(input, vaultId);

  if (!payload.wrappedKeys || !payload.provisionedDevice) {
    throw new Error("Provisioning did not return vault keys or device credentials.");
  }

  const verifier = await createVaultVerifier(
    vaultId,
    input.secretKind === "recovery" ? normalizeRecoveryKey(input.secret) : input.secret,
  );

  const config: BrowserVaultConfig = {
    version: 1,
    userId: input.userId ?? accountSession?.userId ?? null,
    vaultId,
    displayName: input.displayName ?? accountSession?.displayName ?? "DOL user",
    deviceId: payload.provisionedDevice.deviceId,
    deviceName: payload.provisionedDevice.deviceName,
    deviceToken: payload.provisionedDevice.deviceToken,
    relayUrl: getBuiltInRelayUrl(),
    passphraseVerifier: input.secretKind === "passphrase" ? verifier : null,
    recoveryVerifier: input.secretKind === "recovery" ? verifier : null,
    relayProvisionedAt: payload.serverTime,
    wrappedKeys: payload.wrappedKeys,
    createdAt: payload.serverTime,
  };

  const masterKey = await unlockBrowserVaultKey(config, input.secret, input.secretKind);
  const manifest = createEmptyManifest(vaultId);
  const index = createEmptyIndex();
  const noteFiles: Record<string, string> = {};

  for (const item of payload.items) {
    await applyRemoteItem(config, masterKey, manifest, index, noteFiles, item);
  }

  persistSnapshot(config, manifest, index, noteFiles);

  return {
    config,
    manifest,
    index,
    noteFiles,
    masterKey,
  };
}

export async function loadBrowserNoteDraft(noteId: string, index: BrowserVaultIndex, noteFiles: Record<string, string>) {
  const summary = index.notes.find((note) => note.noteId === noteId);

  if (!summary) {
    throw new Error("Note not found.");
  }

  const markdown = noteFiles[summary.path];

  if (!markdown) {
    throw new Error("Local browser note is missing.");
  }

  return parseMarkdownNote(markdown);
}

export async function saveNoteLocally(
  config: BrowserVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
  input: BrowserSaveNoteInput,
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

  noteFiles[path] = markdown;

  manifest.entries[fileId] = {
    fileId,
    path,
    syncHash,
    revision: existingEntry?.revision ?? 0,
    updatedAt: frontmatter.updatedAt,
    isDeleted: false,
    entityType: "note",
    size: new TextEncoder().encode(markdown).length,
  };
  manifest.updatedAt = draftTimestamp;

  upsertSummary(index, summaryFromDraft({ frontmatter, body: input.body }, path, fileId, manifest.entries[fileId]!.revision));
  upsertQueue(index, {
    fileId,
    operation: "upsert",
    baseRevision: existingEntry?.revision ? existingEntry.revision : null,
    queuedAt: draftTimestamp,
  });
  index.lastError = null;

  persistSnapshot(config, manifest, index, noteFiles);

  return noteId;
}

export async function deleteNoteLocally(
  config: BrowserVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
  noteId: string,
) {
  const summary = index.notes.find((note) => note.noteId === noteId);

  if (!summary) {
    return;
  }

  const existingEntry = manifest.entries[summary.fileId];
  const deletedAt = now();
  delete noteFiles[summary.path];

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

  persistSnapshot(config, manifest, index, noteFiles);
}

async function writeImportedNote(
  config: BrowserVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
  markdown: string,
  remoteItem: SyncPullItem,
) {
  const parsed = parseMarkdownNote(markdown);
  const path = parsed.frontmatter.path;
  const computedFileId = await computeFileId(masterKey, path);

  if (computedFileId !== remoteItem.fileId) {
    throw new Error("Remote fileId does not match the decrypted note path.");
  }

  noteFiles[path] = markdown;

  manifest.entries[remoteItem.fileId] = {
    fileId: remoteItem.fileId,
    path,
    syncHash: remoteItem.manifest.syncHash,
    revision: remoteItem.manifest.revision,
    updatedAt: remoteItem.manifest.updatedAt,
    isDeleted: false,
    entityType: "note",
    size: remoteItem.manifest.size,
  };
  upsertSummary(index, summaryFromDraft(parsed, path, remoteItem.fileId, remoteItem.manifest.revision));
  clearQueueItem(index, remoteItem.fileId);
  index.lastError = null;
  persistSnapshot(config, manifest, index, noteFiles);
}

async function createConflictCopy(
  config: BrowserVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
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
  const conflictDraft: BrowserNoteDraft = {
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

  noteFiles[conflictDraft.frontmatter.path] = conflictMarkdown;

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
  config: BrowserVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
  localEntry: ManifestEntry,
  remoteItem: SyncPullItem,
) {
  if (remoteItem.blob) {
    const remoteMarkdown = await decryptVaultContent(masterKey, remoteItem.blob);
    await createConflictCopy(config, masterKey, manifest, index, noteFiles, remoteMarkdown, remoteItem);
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
  config: BrowserVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
  remoteItem: SyncPullItem,
) {
  const localEntry = manifest.entries[remoteItem.fileId];
  const localQueueItem = index.queue.find((item) => item.fileId === remoteItem.fileId);

  if (localEntry && localQueueItem) {
    await applyConflict(config, masterKey, manifest, index, noteFiles, localEntry, remoteItem);
    return;
  }

  if (remoteItem.manifest.isDeleted) {
    if (localEntry?.path) {
      delete noteFiles[localEntry.path];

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
    persistSnapshot(config, manifest, index, noteFiles);
    return;
  }

  if (!remoteItem.blob) {
    throw new Error("Remote item is missing the encrypted blob.");
  }

  const markdown = await decryptVaultContent(masterKey, remoteItem.blob);
  await writeImportedNote(config, masterKey, manifest, index, noteFiles, markdown, remoteItem);
}

async function buildPushItems(
  config: BrowserVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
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
      const markdown = noteFiles[entry.path];

      if (!markdown) {
        throw new Error(`Local browser note for ${entry.path} is missing.`);
      }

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
  config: BrowserVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
) {
  const { deviceId, deviceToken } = requireDeviceSession(config);
  const items = await buildPushItems(config, masterKey, manifest, index, noteFiles);

  if (items.length === 0) {
    return {
      acceptedCount: 0,
      conflictCount: 0,
    };
  }

  const response = await fetch(buildApiUrl(config.relayUrl, "/api/v1/sync/push"), {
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
      await applyConflict(config, masterKey, manifest, index, noteFiles, localEntry, conflict.remote);
      conflictCount += 1;
    }
  }

  return {
    acceptedCount,
    conflictCount,
  };
}

export async function syncBrowserVault(
  config: BrowserVaultConfig,
  masterKey: string,
  manifest: VaultManifest,
  index: BrowserVaultIndex,
  noteFiles: Record<string, string>,
  options?: {
    accessToken?: string | null;
  },
) {
  const MAX_PUSH_PASSES = 3;
  let syncedConfig = config;

  if (!syncedConfig.deviceId || !syncedConfig.deviceToken) {
    syncedConfig = await bootstrapRelayVault(syncedConfig, options?.accessToken);
    persistSnapshot(syncedConfig, manifest, index, noteFiles);
  }

  const { deviceId, deviceToken } = requireDeviceSession(syncedConfig);
  const pullResponse = await fetch(buildApiUrl(syncedConfig.relayUrl, "/api/v1/sync/pull"), {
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
    await applyRemoteItem(syncedConfig, masterKey, manifest, index, noteFiles, item);
  }

  for (let attempt = 0; attempt < MAX_PUSH_PASSES; attempt += 1) {
    if (index.queue.length === 0) {
      break;
    }

    const result = await pushQueue(syncedConfig, masterKey, manifest, index, noteFiles);

    if (result.conflictCount === 0) {
      break;
    }
  }

  index.lastSyncAt = now();
  index.lastError = null;
  manifest.updatedAt = index.lastSyncAt;
  persistSnapshot(syncedConfig, manifest, index, noteFiles);

  return syncedConfig;
}
