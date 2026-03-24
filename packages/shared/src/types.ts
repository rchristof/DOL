export type EntityType = "note";

export interface NoteFrontmatter {
  id: string;
  title: string;
  slug: string;
  path: string;
  createdAt: string;
  updatedAt: string;
  tags: string[];
  entityType: "note";
}

export interface VaultEntry {
  fileId: string;
  path: string;
  syncHash: string;
  revision: number;
  updatedAt: string;
  isDeleted: boolean;
  entityType: EntityType;
}

export interface ManifestEntry extends VaultEntry {
  size: number;
}

export interface RemoteManifestEntry extends Omit<ManifestEntry, "path"> {
  updatedByDevice: string;
}

export interface VaultManifest {
  version: 1;
  vaultId: string;
  updatedAt: string;
  entries: Record<string, ManifestEntry>;
}

export interface EncryptedBlobEnvelope {
  version: 1;
  algorithm: "AES-GCM-256";
  nonce: string;
  ciphertext: string;
}

export interface WrappedVaultKeyEnvelope {
  version: 1;
  kind: "passphrase" | "recovery";
  salt: string;
  iterations: number;
  blob: EncryptedBlobEnvelope;
}

export interface WrappedVaultKeys {
  passphrase: WrappedVaultKeyEnvelope;
  recovery: WrappedVaultKeyEnvelope;
}

export interface SyncPushItem {
  fileId: string;
  baseRevision: number | null;
  manifest: RemoteManifestEntry;
  blob: EncryptedBlobEnvelope | null;
}

export interface SyncPullItem {
  fileId: string;
  manifest: RemoteManifestEntry;
  blob: EncryptedBlobEnvelope | null;
}

export interface VaultBootstrapRequest {
  vaultId: string;
  displayName: string;
  deviceName: string;
  passphraseVerifier: string;
  recoveryVerifier: string;
  wrappedKeys: WrappedVaultKeys;
}

export interface VaultBootstrapResponse {
  userId: string;
  vaultId: string;
  deviceId: string;
  deviceToken: string;
  wrappedKeys: WrappedVaultKeys;
  serverTime: string;
}

export interface SyncDeviceAuth {
  mode: "device";
  vaultId: string;
  deviceId: string;
  deviceToken: string;
}

export interface SyncProvisionAuth {
  mode: "provision";
  vaultId: string;
  deviceName: string;
  verifierKind: "passphrase" | "recovery";
  verifier: string;
}

export type SyncPullRequest = (SyncDeviceAuth | SyncProvisionAuth) & {
  knownManifest: Record<string, number>;
};

export interface ProvisionedDeviceSession {
  deviceId: string;
  deviceToken: string;
  deviceName: string;
}

export interface SyncPullResponse {
  serverTime: string;
  items: SyncPullItem[];
  wrappedKeys?: WrappedVaultKeys;
  provisionedDevice?: ProvisionedDeviceSession;
}

export interface SyncPushRequest extends SyncDeviceAuth {
  items: SyncPushItem[];
}

export interface SyncConflict {
  fileId: string;
  reason: "revision_mismatch";
  remote: SyncPullItem;
}

export interface SyncPushResponse {
  serverTime: string;
  accepted: Array<{
    fileId: string;
    manifest: RemoteManifestEntry;
  }>;
  conflicts: SyncConflict[];
}
