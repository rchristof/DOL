"use client";

import { useDeferredValue, useEffect, useState } from "react";

import {
  bootstrapBrowserVault,
  deleteNoteLocally,
  loadBrowserNoteDraft,
  loadBrowserVaultAccountSession,
  loadBrowserVaultSnapshot,
  provisionBrowserVault,
  saveNoteLocally,
  syncBrowserVault,
  unlockBrowserVaultKey,
  type BrowserVaultAccountSession,
  type BrowserVaultConfig,
  type BrowserVaultIndex,
  type BrowserVaultSnapshot,
} from "@/lib/browser-vault";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import type { VaultManifest } from "@dol/shared/types";

import styles from "./page.module.css";
import VaultWorkspace from "./vault-workspace";

type VaultStatus = "loading" | "setup" | "locked" | "ready" | "syncing";
type UnlockMode = "passphrase" | "recovery";
type SetupMode = "start" | "restore";
type AuthMode = "sign-in" | "sign-up";
type AuthState = "checking" | "signed_out" | "signed_in";

const DEFAULT_DEVICE_NAME = "This browser";
const DEFAULT_DISPLAY_NAME = "DOL user";
const SUPABASE_AUTH_ENABLED =
  Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()) &&
  Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY?.trim() ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
  );

function PillButton({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className={`${styles.pillButton} ${active ? styles.pillButtonActive : ""}`}>
      {label}
    </button>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  secret,
  multiline,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  secret?: boolean;
  multiline?: boolean;
}) {
  return (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>{label}</span>
      {multiline ? (
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className={`${styles.input} ${styles.textarea}`}
        />
      ) : (
        <input
          type={secret ? "password" : "text"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className={styles.input}
        />
      )}
    </label>
  );
}

function assertReadyState(
  config: BrowserVaultConfig | null,
  manifest: VaultManifest | null,
  index: BrowserVaultIndex | null,
  masterKey: string | null,
  noteFiles: Record<string, string>,
) {
  if (!config || !manifest || !index || !masterKey) {
    throw new Error("Vault is locked.");
  }

  return {
    config,
    manifest,
    index,
    masterKey,
    noteFiles,
  };
}

function cloneIndex(index: BrowserVaultIndex | null) {
  if (!index) {
    return null;
  }

  return {
    ...index,
    notes: [...index.notes],
    queue: [...index.queue],
  };
}

export default function VaultApp() {
  const [status, setStatus] = useState<VaultStatus>("loading");
  const [authState, setAuthState] = useState<AuthState>(SUPABASE_AUTH_ENABLED ? "checking" : "signed_in");
  const [authMode, setAuthMode] = useState<AuthMode>("sign-in");
  const [accountSession, setAccountSession] = useState<BrowserVaultAccountSession | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);

  const [config, setConfig] = useState<BrowserVaultConfig | null>(null);
  const [manifest, setManifest] = useState<VaultManifest | null>(null);
  const [index, setIndex] = useState<BrowserVaultIndex | null>(null);
  const [noteFiles, setNoteFiles] = useState<Record<string, string>>({});
  const [masterKey, setMasterKey] = useState<string | null>(null);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setupMode, setSetupMode] = useState<SetupMode>("start");
  const [unlockMode, setUnlockMode] = useState<UnlockMode>("passphrase");
  const [deviceName, setDeviceName] = useState(DEFAULT_DEVICE_NAME);
  const [passphrase, setPassphrase] = useState("");
  const [restoreId, setRestoreId] = useState("");
  const [secret, setSecret] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [search, setSearch] = useState("");
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [draftBody, setDraftBody] = useState("");

  const deferredSearch = useDeferredValue(search);
  const isBusy = status === "loading" || status === "syncing" || authState === "checking";
  const filteredNotes =
    index?.notes.filter((note) => {
      const haystack = `${note.title}\n${note.excerpt}\n${note.tags.join(" ")}`.toLowerCase();
      return haystack.includes(deferredSearch.trim().toLowerCase());
    }) ?? [];
  const selectedSummary = index?.notes.find((note) => note.noteId === selectedNoteId) ?? index?.notes[0] ?? null;
  const relayConnected = Boolean(config?.deviceId && config?.deviceToken);
  const currentStorageUserId = config?.userId ?? accountSession?.userId ?? null;
  const accountHasSyncedVault = Boolean(accountSession?.vaultId);

  function applySnapshot(snapshot: BrowserVaultSnapshot, nextStatus: VaultStatus) {
    setConfig(snapshot.config);
    setManifest(snapshot.manifest);
    setIndex(snapshot.index);
    setNoteFiles(snapshot.noteFiles);
    setMasterKey(null);
    setRecoveryKey(null);
    setSelectedNoteId(null);
    setDraftTitle("");
    setDraftTags("");
    setDraftBody("");
    setSecret("");
    setPassphrase("");
    setStatus(nextStatus);
  }

  async function hydrateForAccount(nextAccessToken: string, userId: string) {
    const nextAccountSession = await loadBrowserVaultAccountSession(nextAccessToken);
    const snapshot = loadBrowserVaultSnapshot(userId);

    setAccountSession(nextAccountSession);
    setAccessToken(nextAccessToken);
    setSetupMode(nextAccountSession.vaultId ? "restore" : "start");
    applySnapshot(snapshot, snapshot.config ? "locked" : "setup");
  }

  useEffect(() => {
    if (!SUPABASE_AUTH_ENABLED) {
      try {
        const snapshot = loadBrowserVaultSnapshot();
        setConfig(snapshot.config);
        setManifest(snapshot.manifest);
        setIndex(snapshot.index);
        setNoteFiles(snapshot.noteFiles);
        setStatus(snapshot.config ? "locked" : "setup");
        setAuthState("signed_in");
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : "Unable to load the browser vault.");
        setStatus("setup");
      }

      return;
    }

    const supabase = getSupabaseBrowserClient();
    let active = true;

    async function syncFromSession(nextSession: { access_token: string; user: { id: string } } | null) {
      if (!active) {
        return;
      }

      setError(null);

      if (!nextSession) {
        setAuthState("signed_out");
        setAccessToken(null);
        setAccountSession(null);
        setConfig(null);
        setManifest(null);
        setIndex(null);
        setNoteFiles({});
        setMasterKey(null);
        setRecoveryKey(null);
        setSelectedNoteId(null);
        setDraftTitle("");
        setDraftTags("");
        setDraftBody("");
        setSecret("");
        setPassphrase("");
        setStatus("setup");
        return;
      }

      setAuthState("checking");

      try {
        await hydrateForAccount(nextSession.access_token, nextSession.user.id);

        if (active) {
          setAuthState("signed_in");
        }
      } catch (sessionError) {
        if (!active) {
          return;
        }

        setError(sessionError instanceof Error ? sessionError.message : "Unable to load the authenticated vault.");
        setAuthState("signed_in");
        setStatus("setup");
      }
    }

    void supabase.auth.getSession().then(async ({ data, error: sessionError }) => {
      if (sessionError) {
        if (active) {
          setError(sessionError.message);
          setAuthState("signed_out");
          setStatus("setup");
        }

        return;
      }

      await syncFromSession(data.session);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      void syncFromSession(nextSession);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (status !== "ready" || !index) {
      return;
    }

    if (!selectedNoteId || !index.notes.some((note) => note.noteId === selectedNoteId)) {
      setSelectedNoteId(index.notes[0]?.noteId ?? null);
    }
  }, [index, selectedNoteId, status]);

  useEffect(() => {
    let cancelled = false;

    async function loadDraft() {
      if (status !== "ready" || !selectedNoteId || !index) {
        return;
      }

      try {
        const note = await loadBrowserNoteDraft(selectedNoteId, index, noteFiles);

        if (cancelled) {
          return;
        }

        setDraftTitle(note.frontmatter.title);
        setDraftTags(note.frontmatter.tags.join(", "));
        setDraftBody(note.body);
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load the selected note.");
        }
      }
    }

    void loadDraft();

    return () => {
      cancelled = true;
    };
  }, [index, noteFiles, selectedNoteId, status]);

  async function handleAuthSubmit() {
    if (!SUPABASE_AUTH_ENABLED) {
      return;
    }

    try {
      setAuthState("checking");
      setError(null);

      const supabase = getSupabaseBrowserClient();

      if (authMode === "sign-in") {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });

        if (signInError) {
          throw signInError;
        }
      } else {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });

        if (signUpError) {
          throw signUpError;
        }

        if (!data.session) {
          setAuthState("signed_out");
          setError("Check your email to confirm the account, then sign in here.");
          setPassword("");
          return;
        }
      }

      setPassword("");
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : "Unable to authenticate with Supabase.");
      setAuthState("signed_out");
    }
  }

  async function handleSignOut() {
    if (!SUPABASE_AUTH_ENABLED) {
      handleLock();
      return;
    }

    try {
      setAuthState("checking");
      setError(null);
      const supabase = getSupabaseBrowserClient();
      const { error: signOutError } = await supabase.auth.signOut();

      if (signOutError) {
        throw signOutError;
      }
    } catch (signOutError) {
      setError(signOutError instanceof Error ? signOutError.message : "Unable to sign out right now.");
      setAuthState("signed_in");
    }
  }

  async function handleStart() {
    try {
      setStatus("syncing");
      setError(null);

      const snapshot = await bootstrapBrowserVault({
        displayName: accountSession?.displayName ?? DEFAULT_DISPLAY_NAME,
        deviceName,
        passphrase,
        userId: currentStorageUserId,
        accessToken,
      });

      setConfig(snapshot.config);
      setManifest(snapshot.manifest);
      setIndex(snapshot.index);
      setNoteFiles({ ...snapshot.noteFiles });
      setMasterKey(snapshot.masterKey);
      setRecoveryKey(snapshot.recoveryKey);
      setSelectedNoteId(snapshot.selectedNoteId);
      setError(snapshot.warning ?? null);
      setPassphrase("");
      setStatus("ready");
      setAccountSession((current) =>
        current
          ? {
              ...current,
              vaultId: snapshot.config.vaultId,
              displayName: snapshot.config.displayName,
              createdAt: current.createdAt ?? snapshot.config.createdAt,
            }
          : current,
      );
    } catch (bootstrapError) {
      setError(bootstrapError instanceof Error ? bootstrapError.message : "Unable to prepare the browser vault.");
      setStatus(config ? "locked" : "setup");
    }
  }

  async function handleRestore() {
    try {
      setStatus("syncing");
      setError(null);

      const snapshot = await provisionBrowserVault({
        vaultId: SUPABASE_AUTH_ENABLED ? undefined : restoreId,
        deviceName,
        secret,
        secretKind: unlockMode,
        userId: currentStorageUserId,
        displayName: accountSession?.displayName ?? DEFAULT_DISPLAY_NAME,
        accessToken,
      });

      setConfig(snapshot.config);
      setManifest(snapshot.manifest);
      setIndex(snapshot.index);
      setNoteFiles({ ...snapshot.noteFiles });
      setMasterKey(snapshot.masterKey);
      setRecoveryKey(null);
      setSelectedNoteId(snapshot.index.notes[0]?.noteId ?? null);
      setSecret("");
      setStatus("ready");
      setAccountSession((current) =>
        current
          ? {
              ...current,
              vaultId: snapshot.config.vaultId,
              displayName: snapshot.config.displayName,
              createdAt: current.createdAt ?? snapshot.config.createdAt,
            }
          : current,
      );
    } catch (provisionError) {
      setError(provisionError instanceof Error ? provisionError.message : "Unable to restore the synced vault.");
      setStatus(config ? "locked" : "setup");
    }
  }

  async function handleUnlock() {
    if (!config) {
      return;
    }

    try {
      setStatus("syncing");
      setError(null);

      const unlockedKey = await unlockBrowserVaultKey(config, secret, unlockMode);
      const snapshot = loadBrowserVaultSnapshot(currentStorageUserId);

      setConfig(snapshot.config);
      setManifest(snapshot.manifest);
      setIndex(snapshot.index);
      setNoteFiles(snapshot.noteFiles);
      setMasterKey(unlockedKey);
      setSecret("");
      setStatus("ready");
    } catch (unlockError) {
      setError(unlockError instanceof Error ? unlockError.message : "Unable to unlock the browser vault.");
      setStatus("locked");
    }
  }

  function handleLock() {
    setMasterKey(null);
    setRecoveryKey(null);
    setStatus(config ? "locked" : "setup");
  }

  async function handleCreateNote() {
    try {
      const ready = assertReadyState(config, manifest, index, masterKey, noteFiles);
      const nextNoteId = await saveNoteLocally(ready.config, ready.masterKey, ready.manifest, ready.index, ready.noteFiles, {
        title: "Untitled",
        body: "",
        tags: [],
      });

      setManifest({ ...ready.manifest });
      setIndex(cloneIndex(ready.index));
      setNoteFiles({ ...ready.noteFiles });
      setSelectedNoteId(nextNoteId);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Unable to create a note.");
    }
  }

  async function handleSaveNote() {
    if (!selectedSummary) {
      return;
    }

    try {
      const ready = assertReadyState(config, manifest, index, masterKey, noteFiles);
      await saveNoteLocally(ready.config, ready.masterKey, ready.manifest, ready.index, ready.noteFiles, {
        noteId: selectedSummary.noteId,
        title: draftTitle,
        body: draftBody,
        tags: draftTags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      });

      setManifest({ ...ready.manifest });
      setIndex(cloneIndex(ready.index));
      setNoteFiles({ ...ready.noteFiles });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save this note.");
    }
  }

  async function handleDeleteNote() {
    if (!selectedSummary) {
      return;
    }

    try {
      const ready = assertReadyState(config, manifest, index, masterKey, noteFiles);
      await deleteNoteLocally(
        ready.config,
        ready.masterKey,
        ready.manifest,
        ready.index,
        ready.noteFiles,
        selectedSummary.noteId,
      );

      setManifest({ ...ready.manifest });
      setIndex(cloneIndex(ready.index));
      setNoteFiles({ ...ready.noteFiles });
      setSelectedNoteId(ready.index.notes[0]?.noteId ?? null);
      setDraftTitle("");
      setDraftTags("");
      setDraftBody("");
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Unable to delete this note.");
    }
  }

  async function handleSyncNow() {
    try {
      const ready = assertReadyState(config, manifest, index, masterKey, noteFiles);
      setStatus("syncing");
      setError(null);

      const nextConfig = await syncBrowserVault(
        ready.config,
        ready.masterKey,
        ready.manifest,
        ready.index,
        ready.noteFiles,
        {
          accessToken,
        },
      );

      setConfig(nextConfig);
      setManifest({ ...ready.manifest });
      setIndex(cloneIndex(ready.index));
      setNoteFiles({ ...ready.noteFiles });
      setStatus("ready");
      setAccountSession((current) =>
        current
          ? {
              ...current,
              vaultId: nextConfig.vaultId,
              displayName: nextConfig.displayName,
              createdAt: current.createdAt ?? nextConfig.createdAt,
            }
          : current,
      );
    } catch (syncError) {
      setError(syncError instanceof Error ? syncError.message : "Unable to sync this browser vault.");
      setStatus("ready");
    }
  }

  if (status === "loading" || authState === "checking") {
    return (
      <main className={styles.centeredPage}>
        <section className={styles.panel}>
          <p className={styles.eyebrow}>DOL Web</p>
          <h1 className={styles.title}>
            {SUPABASE_AUTH_ENABLED ? "Loading your account vault…" : "Loading your browser vault…"}
          </h1>
          <p className={styles.subtitle}>
            {SUPABASE_AUTH_ENABLED
              ? "Checking the current Supabase session and recovering the local markdown cache for this account."
              : "Bringing the local markdown index and encrypted sync state into memory."}
          </p>
        </section>
      </main>
    );
  }

  if (SUPABASE_AUTH_ENABLED && authState === "signed_out") {
    return (
      <main className={styles.page}>
        <section className={styles.hero}>
          <p className={styles.eyebrow}>DOL Web</p>
          <h1 className={styles.heroTitle}>One local-first markdown vault per account.</h1>
          <p className={styles.subtitle}>
            Sign in with Supabase to create or restore the single encrypted sync vault tied to your account.
          </p>
          <p className={styles.helperText}>
            The browser keeps markdown locally. The server only receives encrypted blobs, opaque file IDs and sync hashes.
          </p>
        </section>

        <section className={styles.panel}>
          {error ? <p className={styles.error}>{error}</p> : null}

          <div className={styles.segmentRow}>
            <PillButton label="Sign in" active={authMode === "sign-in"} onClick={() => setAuthMode("sign-in")} />
            <PillButton label="Create account" active={authMode === "sign-up"} onClick={() => setAuthMode("sign-up")} />
          </div>

          <div className={styles.formStack}>
            <Field label="Email" value={email} onChange={setEmail} placeholder="you@example.com" />
            <Field label="Password" value={password} onChange={setPassword} secret />
            <button
              type="button"
              className={styles.primaryButton}
              disabled={isBusy || !email.trim() || !password.trim()}
              onClick={handleAuthSubmit}
            >
              {authMode === "sign-in" ? "Sign in with Supabase" : "Create Supabase account"}
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (status === "setup") {
    const showRestoreFlow = SUPABASE_AUTH_ENABLED ? accountHasSyncedVault : setupMode === "restore";

    return (
      <main className={styles.page}>
        <section className={styles.hero}>
          <p className={styles.eyebrow}>DOL Web</p>
          <h1 className={styles.heroTitle}>
            {SUPABASE_AUTH_ENABLED ? "Your account unlocks one vault." : "A functional browser vault, ready to test on your desktop."}
          </h1>
          <p className={styles.subtitle}>
            {SUPABASE_AUTH_ENABLED
              ? "After login, DOL either creates the account vault automatically or restores the one that already exists."
              : "Notes stay as canonical markdown in browser storage, while sync keeps the server blind with encrypted blobs."}
          </p>
          <p className={styles.helperText}>
            {SUPABASE_AUTH_ENABLED
              ? `Signed in as ${accountSession?.email ?? "your account"}.`
              : "This build will still work locally even if sync is unavailable from the current host."}
          </p>
        </section>

        <section className={styles.panel}>
          {error ? <p className={styles.error}>{error}</p> : null}

          {!SUPABASE_AUTH_ENABLED ? (
            <div className={styles.segmentRow}>
              <PillButton label="Start here" active={setupMode === "start"} onClick={() => setSetupMode("start")} />
              <PillButton label="Restore" active={setupMode === "restore"} onClick={() => setSetupMode("restore")} />
            </div>
          ) : null}

          {!showRestoreFlow ? (
            <div className={styles.formStack}>
              <p className={styles.helperText}>
                {SUPABASE_AUTH_ENABLED
                  ? "This account does not have a vault yet. Choose the passphrase for the single vault DOL will create automatically."
                  : "DOL creates the browser vault automatically. You only choose the passphrase and a label for this browser."}
              </p>
              <Field label="Browser name" value={deviceName} onChange={setDeviceName} />
              <Field label="Passphrase" value={passphrase} onChange={setPassphrase} secret />
              <button
                type="button"
                className={styles.primaryButton}
                disabled={isBusy || !passphrase.trim()}
                onClick={handleStart}
              >
                {isBusy ? "Preparing…" : SUPABASE_AUTH_ENABLED ? "Create my vault" : "Start using DOL Web"}
              </button>
            </div>
          ) : (
            <div className={styles.formStack}>
              <p className={styles.helperText}>
                {SUPABASE_AUTH_ENABLED
                  ? "We found the synced vault for this account. Unlock it with your passphrase or recovery key to restore it into this browser."
                  : "Restore the same synced vault into this browser by using the internal sync ID and your passphrase or recovery key."}
              </p>
              {!SUPABASE_AUTH_ENABLED ? <Field label="Sync ID" value={restoreId} onChange={setRestoreId} /> : null}
              <Field label="Browser name" value={deviceName} onChange={setDeviceName} />
              <div className={styles.segmentRow}>
                <PillButton
                  label="Passphrase"
                  active={unlockMode === "passphrase"}
                  onClick={() => setUnlockMode("passphrase")}
                />
                <PillButton
                  label="Recovery key"
                  active={unlockMode === "recovery"}
                  onClick={() => setUnlockMode("recovery")}
                />
              </div>
              <Field
                label={unlockMode === "passphrase" ? "Passphrase" : "Recovery key"}
                value={secret}
                onChange={setSecret}
                secret={unlockMode === "passphrase"}
              />
              <button
                type="button"
                className={styles.primaryButton}
                disabled={isBusy || (!SUPABASE_AUTH_ENABLED && !restoreId.trim()) || !secret.trim()}
                onClick={handleRestore}
              >
                {isBusy ? "Restoring…" : "Restore this browser"}
              </button>
            </div>
          )}
        </section>
      </main>
    );
  }

  if (status === "locked") {
    return (
      <main className={styles.centeredPage}>
        <section className={styles.panel}>
          <p className={styles.eyebrow}>Vault locked</p>
          <h1 className={styles.title}>Unlock your browser vault.</h1>
          <p className={styles.subtitle}>
            The markdown index stays in browser storage, but the key only exists after you unlock it here.
          </p>
          {accountSession?.email ? <p className={styles.helperText}>Signed in as {accountSession.email}.</p> : null}
          {error ? <p className={styles.error}>{error}</p> : null}

          <div className={styles.segmentRow}>
            <PillButton label="Passphrase" active={unlockMode === "passphrase"} onClick={() => setUnlockMode("passphrase")} />
            <PillButton label="Recovery key" active={unlockMode === "recovery"} onClick={() => setUnlockMode("recovery")} />
          </div>

          <div className={styles.formStack}>
            <Field
              label={unlockMode === "passphrase" ? "Passphrase" : "Recovery key"}
              value={secret}
              onChange={setSecret}
              secret={unlockMode === "passphrase"}
            />
            <div className={styles.toolbarRow}>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={isBusy || !secret.trim()}
                onClick={handleUnlock}
              >
                {isBusy ? "Unlocking…" : "Unlock vault"}
              </button>
              {SUPABASE_AUTH_ENABLED ? (
                <button type="button" className={styles.ghostButton} onClick={handleSignOut}>
                  Sign out
                </button>
              ) : null}
            </div>
          </div>
        </section>
      </main>
    );
  }

  return (
    <VaultWorkspace
      accountSession={accountSession}
      config={config}
      error={error}
      draftBody={draftBody}
      draftTags={draftTags}
      draftTitle={draftTitle}
      filteredNotes={filteredNotes}
      index={index}
      isSyncing={status === "syncing"}
      onClearRecoveryKey={() => setRecoveryKey(null)}
      onCreateNote={handleCreateNote}
      onDeleteNote={handleDeleteNote}
      onDraftBodyChange={setDraftBody}
      onDraftTagsChange={setDraftTags}
      onDraftTitleChange={setDraftTitle}
      onLock={handleLock}
      onSaveNote={handleSaveNote}
      onSearchChange={setSearch}
      onSelectNote={setSelectedNoteId}
      onSignOut={SUPABASE_AUTH_ENABLED ? handleSignOut : undefined}
      onSyncNow={handleSyncNow}
      recoveryKey={recoveryKey}
      relayConnected={relayConnected}
      search={search}
      selectedSummary={selectedSummary}
      storageUserId={currentStorageUserId}
    />
  );
}
