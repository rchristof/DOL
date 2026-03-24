import type { NoteFrontmatter, VaultManifest, WrappedVaultKeys } from "@dol/shared";

export type UnlockSecretKind = "passphrase" | "recovery";

export interface LocalVaultConfig {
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

export interface NoteSummary {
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

export interface SyncQueueItem {
  fileId: string;
  operation: "upsert" | "delete";
  baseRevision: number | null;
  queuedAt: string;
}

export interface LocalVaultIndex {
  version: 1;
  notes: NoteSummary[];
  queue: SyncQueueItem[];
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface NoteDraft {
  frontmatter: NoteFrontmatter;
  body: string;
}

export interface VaultBootstrapInput {
  displayName: string;
  deviceName: string;
  relayUrl: string;
  passphrase: string;
}

export interface VaultProvisionInput {
  vaultId: string;
  deviceName: string;
  relayUrl: string;
  secret: string;
  secretKind: UnlockSecretKind;
}

export interface SaveNoteInput {
  noteId?: string;
  title: string;
  body: string;
  tags: string[];
}

export interface VaultSnapshot {
  config: LocalVaultConfig | null;
  manifest: VaultManifest | null;
  index: LocalVaultIndex | null;
}
