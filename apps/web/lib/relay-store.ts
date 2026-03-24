import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
  RemoteManifestEntry,
  SyncConflict,
  SyncDeviceAuth,
  SyncPullItem,
  SyncPullRequest,
  SyncPullResponse,
  SyncPushItem,
  SyncPushRequest,
  SyncPushResponse,
  VaultBootstrapRequest,
  VaultBootstrapResponse,
  WrappedVaultKeys,
} from "@dol/shared/types";
import { bytesToBase64Url } from "@dol/shared/base64";
import { createSupabaseAdminClient, isSupabaseConfigured } from "./supabase.ts";

type RelayUserRecord = {
  userId: string;
  vaultId: string;
  displayName: string;
  passphraseVerifier: string;
  recoveryVerifier: string;
  createdAt: string;
};

type RelayDeviceRecord = {
  vaultId: string;
  deviceId: string;
  deviceName: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string;
};

type RelayWrappedVaultKeyRecord = {
  vaultId: string;
  wrappedKeys: WrappedVaultKeys;
  createdAt: string;
  updatedAt: string;
};

type RelayFileRecord = {
  vaultId: string;
  fileId: string;
  revision: number;
  syncHash: string;
  size: number;
  isDeleted: boolean;
  ciphertext: string | null;
  nonce: string | null;
  updatedByDevice: string;
  updatedAt: string;
};

type RelayStoreData = {
  version: 1;
  users: RelayUserRecord[];
  devices: RelayDeviceRecord[];
  wrappedVaultKeys: RelayWrappedVaultKeyRecord[];
  files: RelayFileRecord[];
};

export type RelayVaultSession = {
  userId: string;
  vaultId: string | null;
  displayName: string | null;
  createdAt: string | null;
};

const EMPTY_STORE: RelayStoreData = {
  version: 1,
  users: [],
  devices: [],
  wrappedVaultKeys: [],
  files: [],
};

let storeWriteQueue = Promise.resolve();

export class RelayStoreError extends Error {
  public readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "RelayStoreError";
    this.status = status;
  }
}

function now() {
  return new Date().toISOString();
}

function hashToken(value: string) {
  return createHash("sha256").update(value).digest("base64url");
}

function generateToken() {
  return bytesToBase64Url(randomBytes(32));
}

function createId(prefix: string) {
  return `${prefix}_${randomUUID()}`;
}

function getStoreLocation() {
  const storePath = process.env.DOL_RELAY_STORE_PATH ?? path.join(process.cwd(), ".dol-relay", "store.json");

  return {
    storePath,
    storeDir: path.dirname(storePath),
  };
}

async function ensureStoreFile() {
  const { storeDir, storePath } = getStoreLocation();
  await mkdir(storeDir, { recursive: true });

  try {
    await readFile(storePath, "utf8");
  } catch {
    await writeFile(storePath, JSON.stringify(EMPTY_STORE, null, 2), "utf8");
  }
}

async function readStore() {
  await ensureStoreFile();
  const { storePath } = getStoreLocation();
  const content = await readFile(storePath, "utf8");
  return JSON.parse(content) as RelayStoreData;
}

async function writeStore(store: RelayStoreData) {
  await ensureStoreFile();
  const { storeDir, storePath } = getStoreLocation();
  const tempPath = path.join(storeDir, `store-${randomUUID()}.tmp`);
  await writeFile(tempPath, JSON.stringify(store, null, 2), "utf8");
  await rename(tempPath, storePath);
}

async function withStoreWriteLock<T>(callback: () => Promise<T>) {
  const previous = storeWriteQueue;
  let release = () => {};
  storeWriteQueue = new Promise<void>((resolve) => {
    release = resolve;
  });

  await previous;

  try {
    return await callback();
  } finally {
    release();
  }
}

function toPullItem(record: RelayFileRecord): SyncPullItem {
  return {
    fileId: record.fileId,
    manifest: {
      fileId: record.fileId,
      revision: record.revision,
      syncHash: record.syncHash,
      isDeleted: record.isDeleted,
      entityType: "note",
      size: record.size,
      updatedAt: record.updatedAt,
      updatedByDevice: record.updatedByDevice,
    },
    blob:
      record.ciphertext && record.nonce
        ? {
            version: 1,
            algorithm: "AES-GCM-256",
            ciphertext: record.ciphertext,
            nonce: record.nonce,
          }
        : null,
  };
}

function latestFilesByVault(store: RelayStoreData, vaultId: string) {
  const latest = new Map<string, RelayFileRecord>();

  for (const file of store.files) {
    if (file.vaultId !== vaultId) {
      continue;
    }

    const current = latest.get(file.fileId);

    if (!current || current.revision < file.revision) {
      latest.set(file.fileId, file);
    }
  }

  return latest;
}

function getUser(store: RelayStoreData, vaultId: string) {
  return store.users.find((user) => user.vaultId === vaultId);
}

function getWrappedKeys(store: RelayStoreData, vaultId: string) {
  return store.wrappedVaultKeys.find((record) => record.vaultId === vaultId);
}

function getDevice(store: RelayStoreData, auth: SyncDeviceAuth) {
  return store.devices.find(
    (device) =>
      device.vaultId === auth.vaultId &&
      device.deviceId === auth.deviceId &&
      device.tokenHash === hashToken(auth.deviceToken),
  );
}

function assertRemoteManifest(item: SyncPushItem, deviceId: string, nextRevision: number): RemoteManifestEntry {
  if (item.fileId !== item.manifest.fileId) {
    throw new RelayStoreError("Push item fileId does not match manifest fileId.");
  }

  if (!item.manifest.isDeleted && !item.blob) {
    throw new RelayStoreError("Non-deleted items must include an encrypted blob.");
  }

  return {
    fileId: item.fileId,
    syncHash: item.manifest.syncHash,
    revision: nextRevision,
    isDeleted: item.manifest.isDeleted,
    entityType: item.manifest.entityType,
    size: item.manifest.size,
    updatedAt: item.manifest.updatedAt,
    updatedByDevice: deviceId,
  };
}

function touchDevice(device: RelayDeviceRecord) {
  device.lastSeenAt = now();
}

function createDevice(vaultId: string, deviceName: string) {
  const deviceToken = generateToken();
  const createdAt = now();

  return {
    record: {
      vaultId,
      deviceId: createId("device"),
      deviceName: deviceName.trim() || "Unnamed device",
      tokenHash: hashToken(deviceToken),
      createdAt,
      lastSeenAt: createdAt,
    } satisfies RelayDeviceRecord,
    token: deviceToken,
  };
}

function mapSupabaseFileRecord(record: {
  vault_id: string;
  file_id: string;
  revision: number;
  sync_hash: string;
  size: number;
  is_deleted: boolean;
  ciphertext: string | null;
  nonce: string | null;
  updated_by_device: string;
  updated_at: string;
}): RelayFileRecord {
  return {
    vaultId: record.vault_id,
    fileId: record.file_id,
    revision: record.revision,
    syncHash: record.sync_hash,
    size: record.size,
    isDeleted: record.is_deleted,
    ciphertext: record.ciphertext,
    nonce: record.nonce,
    updatedByDevice: record.updated_by_device,
    updatedAt: record.updated_at,
  };
}

async function getVaultSessionSupabase(userId: string): Promise<RelayVaultSession> {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("vaults")
    .select("vault_id, display_name, created_at")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new RelayStoreError(error.message, 500);
  }

  return {
    userId,
    vaultId: data?.vault_id ?? null,
    displayName: data?.display_name ?? null,
    createdAt: data?.created_at ?? null,
  };
}

async function bootstrapVaultSupabase(
  payload: VaultBootstrapRequest,
  authUser: {
    userId: string;
  },
): Promise<VaultBootstrapResponse> {
  const supabase = createSupabaseAdminClient();
  const existing = await getVaultSessionSupabase(authUser.userId);

  if (existing.vaultId) {
    throw new RelayStoreError("Account vault already exists.", 409);
  }

  const device = createDevice(payload.vaultId, payload.deviceName);
  const timestamp = now();
  const { error: vaultError } = await supabase.from("vaults").insert({
    vault_id: payload.vaultId,
    user_id: authUser.userId,
    display_name: payload.displayName.trim() || "DOL user",
    passphrase_verifier: payload.passphraseVerifier,
    recovery_verifier: payload.recoveryVerifier,
    created_at: timestamp,
  });

  if (vaultError) {
    throw new RelayStoreError(vaultError.message, 500);
  }

  const { error: wrappedKeysError } = await supabase.from("vault_wrapped_keys").insert({
    vault_id: payload.vaultId,
    wrapped_keys: payload.wrappedKeys,
    created_at: timestamp,
    updated_at: timestamp,
  });

  if (wrappedKeysError) {
    throw new RelayStoreError(wrappedKeysError.message, 500);
  }

  const { error: deviceError } = await supabase.from("vault_devices").insert({
    vault_id: payload.vaultId,
    device_id: device.record.deviceId,
    device_name: device.record.deviceName,
    token_hash: device.record.tokenHash,
    created_at: timestamp,
    last_seen_at: timestamp,
  });

  if (deviceError) {
    throw new RelayStoreError(deviceError.message, 500);
  }

  return {
    userId: authUser.userId,
    vaultId: payload.vaultId,
    deviceId: device.record.deviceId,
    deviceToken: device.token,
    wrappedKeys: payload.wrappedKeys,
    serverTime: timestamp,
  };
}

async function getSupabaseDevice(auth: SyncDeviceAuth) {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("vault_devices")
    .select("vault_id, device_id, device_name, token_hash, created_at, last_seen_at")
    .eq("vault_id", auth.vaultId)
    .eq("device_id", auth.deviceId)
    .eq("token_hash", hashToken(auth.deviceToken))
    .maybeSingle();

  if (error) {
    throw new RelayStoreError(error.message, 500);
  }

  if (!data) {
    return null;
  }

  return {
    vaultId: data.vault_id,
    deviceId: data.device_id,
    deviceName: data.device_name,
    tokenHash: data.token_hash,
    createdAt: data.created_at,
    lastSeenAt: data.last_seen_at,
  } satisfies RelayDeviceRecord;
}

async function touchSupabaseDevice(device: RelayDeviceRecord) {
  const supabase = createSupabaseAdminClient();
  const { error } = await supabase
    .from("vault_devices")
    .update({
      last_seen_at: now(),
    })
    .eq("vault_id", device.vaultId)
    .eq("device_id", device.deviceId);

  if (error) {
    throw new RelayStoreError(error.message, 500);
  }
}

async function getSupabaseVault(vaultId: string) {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("vaults")
    .select("user_id, vault_id, display_name, passphrase_verifier, recovery_verifier, created_at")
    .eq("vault_id", vaultId)
    .maybeSingle();

  if (error) {
    throw new RelayStoreError(error.message, 500);
  }

  if (!data) {
    return null;
  }

  return {
    userId: data.user_id,
    vaultId: data.vault_id,
    displayName: data.display_name,
    passphraseVerifier: data.passphrase_verifier,
    recoveryVerifier: data.recovery_verifier,
    createdAt: data.created_at,
  } satisfies RelayUserRecord;
}

async function getSupabaseWrappedKeys(vaultId: string) {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("vault_wrapped_keys")
    .select("vault_id, wrapped_keys, created_at, updated_at")
    .eq("vault_id", vaultId)
    .maybeSingle();

  if (error) {
    throw new RelayStoreError(error.message, 500);
  }

  if (!data) {
    return null;
  }

  return {
    vaultId: data.vault_id,
    wrappedKeys: data.wrapped_keys as WrappedVaultKeys,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  } satisfies RelayWrappedVaultKeyRecord;
}

async function getSupabaseLatestFiles(vaultId: string) {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("vault_files_current")
    .select("vault_id, file_id, revision, sync_hash, size, is_deleted, ciphertext, nonce, updated_by_device, updated_at")
    .eq("vault_id", vaultId);

  if (error) {
    throw new RelayStoreError(error.message, 500);
  }

  return (data ?? []).map(mapSupabaseFileRecord);
}

async function pullSyncSupabase(request: SyncPullRequest): Promise<SyncPullResponse> {
  let wrappedKeys: WrappedVaultKeys | undefined;
  let provisionedDevice: SyncPullResponse["provisionedDevice"];

  if (request.mode === "device") {
    const device = await getSupabaseDevice(request);

    if (!device) {
      throw new RelayStoreError("Invalid device credentials.", 401);
    }

    await touchSupabaseDevice(device);
  } else {
    const user = await getSupabaseVault(request.vaultId);

    if (!user) {
      throw new RelayStoreError("Vault was not found.", 404);
    }

    const expectedVerifier = request.verifierKind === "passphrase" ? user.passphraseVerifier : user.recoveryVerifier;

    if (request.verifier !== expectedVerifier) {
      throw new RelayStoreError("Invalid vault credentials.", 401);
    }

    const wrappedRecord = await getSupabaseWrappedKeys(request.vaultId);

    if (!wrappedRecord) {
      throw new RelayStoreError("Vault keys are not available.", 500);
    }

    const device = createDevice(request.vaultId, request.deviceName);
    const supabase = createSupabaseAdminClient();
    const { error } = await supabase.from("vault_devices").insert({
      vault_id: request.vaultId,
      device_id: device.record.deviceId,
      device_name: device.record.deviceName,
      token_hash: device.record.tokenHash,
      created_at: device.record.createdAt,
      last_seen_at: device.record.lastSeenAt,
    });

    if (error) {
      throw new RelayStoreError(error.message, 500);
    }

    wrappedKeys = wrappedRecord.wrappedKeys;
    provisionedDevice = {
      deviceId: device.record.deviceId,
      deviceToken: device.token,
      deviceName: device.record.deviceName,
    };
  }

  const items = (await getSupabaseLatestFiles(request.vaultId))
    .filter((record) => (request.knownManifest[record.fileId] ?? 0) < record.revision)
    .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))
    .map(toPullItem);

  return {
    serverTime: now(),
    items,
    wrappedKeys,
    provisionedDevice,
  };
}

async function insertSupabaseFileRecord(
  request: SyncPushRequest,
  device: RelayDeviceRecord,
  item: SyncPushItem,
  nextRevision: number,
) {
  const supabase = createSupabaseAdminClient();
  const manifest = assertRemoteManifest(item, device.deviceId, nextRevision);
  const { data, error } = await supabase
    .from("vault_files_current")
    .insert({
      vault_id: request.vaultId,
      file_id: item.fileId,
      revision: nextRevision,
      sync_hash: manifest.syncHash,
      size: manifest.size,
      is_deleted: manifest.isDeleted,
      ciphertext: item.blob?.ciphertext ?? null,
      nonce: item.blob?.nonce ?? null,
      updated_by_device: device.deviceId,
      updated_at: manifest.updatedAt,
    })
    .select("vault_id, file_id, revision, sync_hash, size, is_deleted, ciphertext, nonce, updated_by_device, updated_at")
    .maybeSingle();

  if (error) {
    return {
      manifest,
      inserted: null,
      error,
    };
  }

  return {
    manifest,
    inserted: data ? mapSupabaseFileRecord(data) : null,
    error: null,
  };
}

async function updateSupabaseFileRecord(
  request: SyncPushRequest,
  device: RelayDeviceRecord,
  item: SyncPushItem,
  expectedRevision: number,
  nextRevision: number,
) {
  const supabase = createSupabaseAdminClient();
  const manifest = assertRemoteManifest(item, device.deviceId, nextRevision);
  const { data, error } = await supabase
    .from("vault_files_current")
    .update({
      revision: nextRevision,
      sync_hash: manifest.syncHash,
      size: manifest.size,
      is_deleted: manifest.isDeleted,
      ciphertext: item.blob?.ciphertext ?? null,
      nonce: item.blob?.nonce ?? null,
      updated_by_device: device.deviceId,
      updated_at: manifest.updatedAt,
    })
    .eq("vault_id", request.vaultId)
    .eq("file_id", item.fileId)
    .eq("revision", expectedRevision)
    .select("vault_id, file_id, revision, sync_hash, size, is_deleted, ciphertext, nonce, updated_by_device, updated_at")
    .maybeSingle();

  if (error) {
    throw new RelayStoreError(error.message, 500);
  }

  return {
    manifest,
    updated: data ? mapSupabaseFileRecord(data) : null,
  };
}

async function getSupabaseCurrentFile(vaultId: string, fileId: string) {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("vault_files_current")
    .select("vault_id, file_id, revision, sync_hash, size, is_deleted, ciphertext, nonce, updated_by_device, updated_at")
    .eq("vault_id", vaultId)
    .eq("file_id", fileId)
    .maybeSingle();

  if (error) {
    throw new RelayStoreError(error.message, 500);
  }

  return data ? mapSupabaseFileRecord(data) : null;
}

async function pushSyncSupabase(request: SyncPushRequest): Promise<SyncPushResponse> {
  const device = await getSupabaseDevice(request);

  if (!device) {
    throw new RelayStoreError("Invalid device credentials.", 401);
  }

  await touchSupabaseDevice(device);

  const accepted: SyncPushResponse["accepted"] = [];
  const conflicts: SyncConflict[] = [];

  for (const item of request.items) {
    const latest = await getSupabaseCurrentFile(request.vaultId, item.fileId);
    const latestRevision = latest?.revision ?? 0;
    const expectedRevision = item.baseRevision ?? 0;

    if (latestRevision !== expectedRevision) {
      if (!latest) {
        throw new RelayStoreError("Push conflict detected without a remote source.", 409);
      }

      conflicts.push({
        fileId: item.fileId,
        reason: "revision_mismatch",
        remote: toPullItem(latest),
      });
      continue;
    }

    if (latestRevision === 0) {
      const insertResult = await insertSupabaseFileRecord(request, device, item, 1);

      if (insertResult.error) {
        const current = await getSupabaseCurrentFile(request.vaultId, item.fileId);

        if (!current) {
          throw new RelayStoreError(insertResult.error.message, 500);
        }

        conflicts.push({
          fileId: item.fileId,
          reason: "revision_mismatch",
          remote: toPullItem(current),
        });
        continue;
      }

      accepted.push({
        fileId: item.fileId,
        manifest: insertResult.manifest,
      });
      continue;
    }

    const updateResult = await updateSupabaseFileRecord(request, device, item, expectedRevision, expectedRevision + 1);

    if (!updateResult.updated) {
      const current = await getSupabaseCurrentFile(request.vaultId, item.fileId);

      if (!current) {
        throw new RelayStoreError("Push conflict detected without a remote source.", 409);
      }

      conflicts.push({
        fileId: item.fileId,
        reason: "revision_mismatch",
        remote: toPullItem(current),
      });
      continue;
    }

    accepted.push({
      fileId: item.fileId,
      manifest: updateResult.manifest,
    });
  }

  return {
    serverTime: now(),
    accepted,
    conflicts,
  };
}

export async function getVaultSession(userId: string): Promise<RelayVaultSession> {
  if (isSupabaseConfigured()) {
    return getVaultSessionSupabase(userId);
  }

  const store = await readStore();
  const user = store.users.find((entry) => entry.userId === userId);

  return {
    userId,
    vaultId: user?.vaultId ?? null,
    displayName: user?.displayName ?? null,
    createdAt: user?.createdAt ?? null,
  };
}

export async function bootstrapVault(
  payload: VaultBootstrapRequest,
  authUser?: {
    userId: string;
  },
): Promise<VaultBootstrapResponse> {
  if (isSupabaseConfigured()) {
    if (!authUser) {
      throw new RelayStoreError("Authentication is required to create the account vault.", 401);
    }

    return bootstrapVaultSupabase(payload, authUser);
  }

  return withStoreWriteLock(async () => {
    const store = await readStore();

    if (getUser(store, payload.vaultId)) {
      throw new RelayStoreError("Vault already exists.", 409);
    }

    const userId = createId("user");
    const device = createDevice(payload.vaultId, payload.deviceName);
    const timestamp = now();

    store.users.push({
      userId,
      vaultId: payload.vaultId,
      displayName: payload.displayName.trim() || "DOL user",
      passphraseVerifier: payload.passphraseVerifier,
      recoveryVerifier: payload.recoveryVerifier,
      createdAt: timestamp,
    });

    store.devices.push(device.record);
    store.wrappedVaultKeys.push({
      vaultId: payload.vaultId,
      wrappedKeys: payload.wrappedKeys,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    await writeStore(store);

    return {
      userId,
      vaultId: payload.vaultId,
      deviceId: device.record.deviceId,
      deviceToken: device.token,
      wrappedKeys: payload.wrappedKeys,
      serverTime: timestamp,
    };
  });
}

export async function pullSync(request: SyncPullRequest): Promise<SyncPullResponse> {
  if (isSupabaseConfigured()) {
    return pullSyncSupabase(request);
  }

  return withStoreWriteLock(async () => {
    const store = await readStore();
    const latest = latestFilesByVault(store, request.vaultId);

    let wrappedKeys: WrappedVaultKeys | undefined;
    let provisionedDevice: SyncPullResponse["provisionedDevice"];

    if (request.mode === "device") {
      const device = getDevice(store, request);

      if (!device) {
        throw new RelayStoreError("Invalid device credentials.", 401);
      }

      touchDevice(device);
    } else {
      const user = getUser(store, request.vaultId);

      if (!user) {
        throw new RelayStoreError("Vault was not found.", 404);
      }

      const expectedVerifier =
        request.verifierKind === "passphrase" ? user.passphraseVerifier : user.recoveryVerifier;

      if (request.verifier !== expectedVerifier) {
        throw new RelayStoreError("Invalid vault credentials.", 401);
      }

      const wrappedRecord = getWrappedKeys(store, request.vaultId);

      if (!wrappedRecord) {
        throw new RelayStoreError("Vault keys are not available.", 500);
      }

      const device = createDevice(request.vaultId, request.deviceName);
      store.devices.push(device.record);
      wrappedKeys = wrappedRecord.wrappedKeys;
      provisionedDevice = {
        deviceId: device.record.deviceId,
        deviceToken: device.token,
        deviceName: device.record.deviceName,
      };
    }

    const items = [...latest.values()]
      .filter((record) => (request.knownManifest[record.fileId] ?? 0) < record.revision)
      .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))
      .map(toPullItem);

    await writeStore(store);

    return {
      serverTime: now(),
      items,
      wrappedKeys,
      provisionedDevice,
    };
  });
}

export async function pushSync(request: SyncPushRequest): Promise<SyncPushResponse> {
  if (isSupabaseConfigured()) {
    return pushSyncSupabase(request);
  }

  return withStoreWriteLock(async () => {
    const store = await readStore();
    const device = getDevice(store, request);

    if (!device) {
      throw new RelayStoreError("Invalid device credentials.", 401);
    }

    touchDevice(device);

    const accepted: SyncPushResponse["accepted"] = [];
    const conflicts: SyncConflict[] = [];

    for (const item of request.items) {
      const latest = latestFilesByVault(store, request.vaultId).get(item.fileId);
      const latestRevision = latest?.revision ?? 0;
      const expectedRevision = item.baseRevision ?? 0;

      if (latestRevision !== expectedRevision) {
        if (!latest) {
          throw new RelayStoreError("Push conflict detected without a remote source.", 409);
        }

        conflicts.push({
          fileId: item.fileId,
          reason: "revision_mismatch",
          remote: toPullItem(latest),
        });
        continue;
      }

      const nextRevision = latestRevision + 1;
      const manifest = assertRemoteManifest(item, device.deviceId, nextRevision);

      store.files.push({
        vaultId: request.vaultId,
        fileId: item.fileId,
        revision: nextRevision,
        syncHash: manifest.syncHash,
        size: manifest.size,
        isDeleted: manifest.isDeleted,
        ciphertext: item.blob?.ciphertext ?? null,
        nonce: item.blob?.nonce ?? null,
        updatedByDevice: device.deviceId,
        updatedAt: manifest.updatedAt,
      });

      accepted.push({
        fileId: item.fileId,
        manifest,
      });
    }

    await writeStore(store);

    return {
      serverTime: now(),
      accepted,
      conflicts,
    };
  });
}
