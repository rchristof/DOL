import { createContext, useContext, useEffect, useState } from "react";

import type { VaultManifest } from "@dol/shared";

import {
  bootstrapVault,
  deleteNoteLocally,
  loadNoteDraft,
  loadVaultSnapshot,
  provisionVault,
  saveNoteLocally,
  syncVault,
  unlockMasterKey,
} from "@/lib/vault/client";
import type {
  LocalVaultConfig,
  LocalVaultIndex,
  NoteDraft,
  UnlockSecretKind,
  VaultBootstrapInput,
  VaultProvisionInput,
} from "@/lib/vault/types";

type VaultStatus = "loading" | "setup" | "locked" | "ready" | "syncing";

interface VaultContextValue {
  status: VaultStatus;
  config: LocalVaultConfig | null;
  manifest: VaultManifest | null;
  index: LocalVaultIndex | null;
  recoveryKey: string | null;
  error: string | null;
  bootstrap: (input: VaultBootstrapInput) => Promise<void>;
  provision: (input: VaultProvisionInput) => Promise<void>;
  unlock: (secret: string, secretKind: UnlockSecretKind) => Promise<void>;
  lock: () => void;
  loadNote: (noteId: string) => Promise<NoteDraft>;
  createNote: () => Promise<string>;
  saveNote: (input: { noteId?: string; title: string; body: string; tags: string[] }) => Promise<string>;
  deleteNote: (noteId: string) => Promise<void>;
  syncNow: () => Promise<void>;
  dismissRecoveryKey: () => void;
}

const VaultContext = createContext<VaultContextValue | null>(null);

function assertReadyState(config: LocalVaultConfig | null, manifest: VaultManifest | null, index: LocalVaultIndex | null, masterKey: string | null) {
  if (!config || !manifest || !index || !masterKey) {
    throw new Error("Vault is locked.");
  }

  return {
    config,
    manifest,
    index,
    masterKey,
  };
}

export function VaultProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<VaultStatus>("loading");
  const [config, setConfig] = useState<LocalVaultConfig | null>(null);
  const [manifest, setManifest] = useState<VaultManifest | null>(null);
  const [index, setIndex] = useState<LocalVaultIndex | null>(null);
  const [masterKey, setMasterKey] = useState<string | null>(null);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const snapshot = await loadVaultSnapshot();

        if (cancelled) {
          return;
        }

        setConfig(snapshot.config);
        setManifest(snapshot.manifest);
        setIndex(snapshot.index);
        setStatus(snapshot.config ? "locked" : "setup");
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load the local vault.");
          setStatus("setup");
        }
      }
    }

    load();

    return () => {
      cancelled = true;
    };
  }, []);

  async function bootstrap(input: VaultBootstrapInput) {
    try {
      setStatus("syncing");
      setError(null);

      const snapshot = await bootstrapVault(input);

      setConfig(snapshot.config);
      setManifest(snapshot.manifest);
      setIndex(snapshot.index);
      setMasterKey(snapshot.masterKey);
      setRecoveryKey(snapshot.recoveryKey);
      setError(snapshot.warning ?? null);
      setStatus("ready");
    } catch (bootstrapError) {
      setError(bootstrapError instanceof Error ? bootstrapError.message : "Unable to bootstrap the vault.");
      setStatus(config ? "locked" : "setup");
    }
  }

  async function provision(input: VaultProvisionInput) {
    try {
      setStatus("syncing");
      setError(null);

      const snapshot = await provisionVault(input);

      setConfig(snapshot.config);
      setManifest(snapshot.manifest);
      setIndex(snapshot.index);
      setMasterKey(snapshot.masterKey);
      setRecoveryKey(null);
      setStatus("ready");
    } catch (provisionError) {
      setError(provisionError instanceof Error ? provisionError.message : "Unable to connect this device.");
      setStatus(config ? "locked" : "setup");
    }
  }

  async function unlock(secret: string, secretKind: UnlockSecretKind) {
    if (!config) {
      return;
    }

    try {
      setStatus("syncing");
      setError(null);

      const unlockedKey = await unlockMasterKey(config, secret, secretKind);
      const snapshot = await loadVaultSnapshot();

      setConfig(snapshot.config);
      setManifest(snapshot.manifest);
      setIndex(snapshot.index);
      setMasterKey(unlockedKey);
      setStatus("ready");
    } catch (unlockError) {
      setError(unlockError instanceof Error ? unlockError.message : "Unable to unlock the vault.");
      setStatus("locked");
    }
  }

  function lock() {
    setMasterKey(null);
    setRecoveryKey(null);
    setStatus(config ? "locked" : "setup");
  }

  async function loadNote(noteId: string) {
    const currentIndex = index;

    if (!currentIndex) {
      throw new Error("Vault is not ready.");
    }

    return loadNoteDraft(noteId, currentIndex);
  }

  async function createNote() {
    const ready = assertReadyState(config, manifest, index, masterKey);
    const noteId = await saveNoteLocally(ready.config, ready.masterKey, ready.manifest, ready.index, {
      title: "Untitled",
      body: "",
      tags: [],
    });

    setManifest({ ...ready.manifest });
    setIndex({
      ...ready.index,
      notes: [...ready.index.notes],
      queue: [...ready.index.queue],
    });

    return noteId;
  }

  async function saveNote(input: { noteId?: string; title: string; body: string; tags: string[] }) {
    const ready = assertReadyState(config, manifest, index, masterKey);
    const noteId = await saveNoteLocally(ready.config, ready.masterKey, ready.manifest, ready.index, input);

    setManifest({ ...ready.manifest });
    setIndex({
      ...ready.index,
      notes: [...ready.index.notes],
      queue: [...ready.index.queue],
    });

    return noteId;
  }

  async function deleteNote(noteId: string) {
    const ready = assertReadyState(config, manifest, index, masterKey);
    await deleteNoteLocally(ready.config, ready.masterKey, ready.manifest, ready.index, noteId);

    setManifest({ ...ready.manifest });
    setIndex({
      ...ready.index,
      notes: [...ready.index.notes],
      queue: [...ready.index.queue],
    });
  }

  async function syncNow() {
    const ready = assertReadyState(config, manifest, index, masterKey);

    try {
      setStatus("syncing");
      setError(null);

      const nextConfig = await syncVault(ready.config, ready.masterKey, ready.manifest, ready.index);

      setConfig(nextConfig);
      setManifest({ ...ready.manifest });
      setIndex({
        ...ready.index,
        notes: [...ready.index.notes],
        queue: [...ready.index.queue],
      });
      setStatus("ready");
    } catch (syncError) {
      setError(syncError instanceof Error ? syncError.message : "Unable to sync the vault.");
      setStatus("ready");
    }
  }

  function dismissRecoveryKey() {
    setRecoveryKey(null);
  }

  return (
    <VaultContext.Provider
      value={{
        status,
        config,
        manifest,
        index,
        recoveryKey,
        error,
        bootstrap,
        provision,
        unlock,
        lock,
        loadNote,
        createNote,
        saveNote,
        deleteNote,
        syncNow,
        dismissRecoveryKey,
      }}
    >
      {children}
    </VaultContext.Provider>
  );
}

export function useVault() {
  const context = useContext(VaultContext);

  if (!context) {
    throw new Error("useVault must be used within VaultProvider.");
  }

  return context;
}
