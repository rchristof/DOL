import { useRouter } from "expo-router";
import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { useVault } from "@/lib/vault/context";

const DEFAULT_DISPLAY_NAME = "DOL user";
const DEFAULT_DEVICE_NAME = "This device";
const APP_SYNC_AVAILABLE = Boolean(process.env.EXPO_PUBLIC_SYNC_SERVER_URL?.trim());

function Field({
  label,
  value,
  onChangeText,
  secureTextEntry,
  placeholder,
  multiline,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  secureTextEntry?: boolean;
  placeholder?: string;
  multiline?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        secureTextEntry={secureTextEntry}
        placeholder={placeholder}
        multiline={multiline}
        placeholderTextColor="#64748b"
        style={[styles.input, multiline && styles.inputMultiline]}
      />
    </View>
  );
}

function PillButton({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={[styles.pillButton, active && styles.pillButtonActive]}>
      <Text style={[styles.pillButtonText, active && styles.pillButtonTextActive]}>{label}</Text>
    </Pressable>
  );
}

export default function NotesScreen() {
  const router = useRouter();
  const vault = useVault();
  const [setupMode, setSetupMode] = useState<"start" | "restore">("start");
  const [unlockMode, setUnlockMode] = useState<"passphrase" | "recovery">("passphrase");
  const [deviceName, setDeviceName] = useState(DEFAULT_DEVICE_NAME);
  const [passphrase, setPassphrase] = useState("");
  const [vaultId, setVaultId] = useState("");
  const [secret, setSecret] = useState("");
  const [query, setQuery] = useState("");

  const isBusy = vault.status === "loading" || vault.status === "syncing";
  const notes =
    vault.index?.notes.filter((note) => {
      const haystack = `${note.title}\n${note.excerpt}\n${note.tags.join(" ")}`.toLowerCase();
      return haystack.includes(query.trim().toLowerCase());
    }) ?? [];

  async function handleCreateVault() {
    await vault.bootstrap({
      displayName: DEFAULT_DISPLAY_NAME,
      deviceName,
      relayUrl: "",
      passphrase,
    });
    setPassphrase("");
  }

  async function handleConnectVault() {
    await vault.provision({
      vaultId,
      deviceName,
      relayUrl: "",
      secret,
      secretKind: unlockMode,
    });
    setSecret("");
  }

  async function handleUnlock() {
    await vault.unlock(secret, unlockMode);
    setSecret("");
  }

  async function handleCreateNote() {
    const noteId = await vault.createNote();
    router.push(`/notes/${noteId}` as never);
  }

  if (vault.status === "loading") {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color="#f97316" size="large" />
        <Text style={styles.helperText}>Loading your local vault…</Text>
      </View>
    );
  }

  if (vault.status === "setup") {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <Text style={styles.eyebrow}>Welcome</Text>
        <Text style={styles.title}>DOL creates your single vault automatically.</Text>
        <Text style={styles.subtitle}>
          Your account has one vault only. It lives on-device first, works offline, and can connect to encrypted sync later.
        </Text>
        <Text style={styles.helperText}>
          {APP_SYNC_AVAILABLE
            ? "This build already knows your sync server. You only need your passphrase."
            : "This build is running without a sync server configured, so it will work local-only for now."}
        </Text>

        {vault.error ? <Text style={styles.error}>{vault.error}</Text> : null}

        <View style={styles.segmentRow}>
          <PillButton label="Start here" active={setupMode === "start"} onPress={() => setSetupMode("start")} />
          <PillButton label="Restore" active={setupMode === "restore"} onPress={() => setSetupMode("restore")} />
        </View>

        {setupMode === "start" ? (
          <View style={styles.card}>
            <Text style={styles.helperText}>
              Choose your passphrase and DOL will generate the vault ID and local structure for you automatically.
            </Text>
            <Field label="Device name" value={deviceName} onChangeText={setDeviceName} />
            <Field label="Passphrase" value={passphrase} onChangeText={setPassphrase} secureTextEntry />

            <Pressable disabled={isBusy || !passphrase.trim()} onPress={handleCreateVault} style={styles.primaryButton}>
              <Text style={styles.primaryButtonText}>{isBusy ? "Preparing…" : "Start using DOL"}</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.card}>
            <Text style={styles.helperText}>
              Use this only on a new device when you want to restore the same vault from the relay.
            </Text>
            <Field label="Sync ID" value={vaultId} onChangeText={setVaultId} />
            <Field label="Device name" value={deviceName} onChangeText={setDeviceName} />

            <View style={styles.segmentRow}>
              <PillButton
                label="Passphrase"
                active={unlockMode === "passphrase"}
                onPress={() => setUnlockMode("passphrase")}
              />
              <PillButton label="Recovery key" active={unlockMode === "recovery"} onPress={() => setUnlockMode("recovery")} />
            </View>

            <Field
              label={unlockMode === "passphrase" ? "Passphrase" : "Recovery key"}
              value={secret}
              onChangeText={setSecret}
              secureTextEntry={unlockMode === "passphrase"}
            />

            <Pressable
              disabled={isBusy || !vaultId.trim() || !secret.trim()}
              onPress={handleConnectVault}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryButtonText}>{isBusy ? "Restoring…" : "Restore from sync"}</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    );
  }

  if (vault.status === "locked") {
    return (
      <ScrollView contentContainerStyle={styles.screen}>
        <Text style={styles.eyebrow}>Vault locked</Text>
        <Text style={styles.title}>Unlock the same encrypted vault on mobile and web.</Text>
        <Text style={styles.subtitle}>
          Your markdown files stay local. The key only exists here after you unlock the vault.
        </Text>

        {vault.error ? <Text style={styles.error}>{vault.error}</Text> : null}

        <View style={styles.segmentRow}>
          <PillButton
            label="Passphrase"
            active={unlockMode === "passphrase"}
            onPress={() => setUnlockMode("passphrase")}
          />
          <PillButton label="Recovery key" active={unlockMode === "recovery"} onPress={() => setUnlockMode("recovery")} />
        </View>

        <View style={styles.card}>
          <Field
            label={unlockMode === "passphrase" ? "Passphrase" : "Recovery key"}
            value={secret}
            onChangeText={setSecret}
            secureTextEntry={unlockMode === "passphrase"}
          />

          <Pressable disabled={isBusy || !secret.trim()} onPress={handleUnlock} style={styles.primaryButton}>
            <Text style={styles.primaryButtonText}>{isBusy ? "Unlocking…" : "Unlock vault"}</Text>
          </Pressable>
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <View style={styles.heroCard}>
        <View style={styles.heroHeader}>
          <View>
            <Text style={styles.eyebrow}>Local-first notes</Text>
            <Text style={styles.title}>Markdown notes inside your personal vault.</Text>
          </View>
          <Pressable onPress={handleCreateNote} style={styles.primaryButtonCompact}>
            <Text style={styles.primaryButtonText}>New note</Text>
          </Pressable>
        </View>

        <Text style={styles.subtitle}>
          {vault.index?.notes.length ?? 0} notes, {vault.index?.queue.length ?? 0} pending sync changes.
        </Text>
      </View>

      {vault.error ? <Text style={styles.error}>{vault.error}</Text> : null}

      <Field label="Search" value={query} onChangeText={setQuery} placeholder="Title, excerpt, tag…" />

      {notes.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>No notes yet</Text>
          <Text style={styles.helperText}>Create the first note and it will be written to `vault/notes/*.md`.</Text>
        </View>
      ) : (
        notes.map((note) => (
          <Pressable
            key={note.noteId}
            onPress={() => router.push(`/notes/${note.noteId}` as never)}
            style={styles.noteCard}
          >
            <Text style={styles.noteTitle}>{note.title}</Text>
            <Text style={styles.noteMeta}>
              Updated {new Date(note.updatedAt).toLocaleString()} · rev {note.revision}
            </Text>
            {note.excerpt ? <Text style={styles.noteExcerpt}>{note.excerpt}</Text> : null}
            {note.tags.length > 0 ? <Text style={styles.noteTags}>#{note.tags.join(" #")}</Text> : null}
          </Pressable>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    padding: 20,
    gap: 16,
    backgroundColor: "#020617",
    minHeight: "100%",
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    backgroundColor: "#020617",
    padding: 24,
  },
  eyebrow: {
    color: "#fb923c",
    textTransform: "uppercase",
    letterSpacing: 1.4,
    fontSize: 12,
    fontWeight: "700",
  },
  title: {
    color: "#f8fafc",
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "700",
    marginTop: 6,
  },
  subtitle: {
    color: "#cbd5e1",
    fontSize: 15,
    lineHeight: 22,
  },
  helperText: {
    color: "#94a3b8",
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  card: {
    backgroundColor: "#0f172a",
    borderRadius: 24,
    padding: 18,
    gap: 14,
    borderWidth: 1,
    borderColor: "#1e293b",
  },
  heroCard: {
    backgroundColor: "#111827",
    borderRadius: 28,
    padding: 20,
    gap: 12,
    borderWidth: 1,
    borderColor: "#1f2937",
  },
  heroHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  field: {
    gap: 8,
  },
  fieldLabel: {
    color: "#e2e8f0",
    fontSize: 14,
    fontWeight: "600",
  },
  input: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#334155",
    backgroundColor: "#020617",
    color: "#f8fafc",
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  inputMultiline: {
    minHeight: 120,
    textAlignVertical: "top",
  },
  segmentRow: {
    flexDirection: "row",
    gap: 10,
    flexWrap: "wrap",
  },
  pillButton: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#334155",
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: "#0f172a",
  },
  pillButtonActive: {
    backgroundColor: "#fb923c",
    borderColor: "#fb923c",
  },
  pillButtonText: {
    color: "#cbd5e1",
    fontWeight: "600",
  },
  pillButtonTextActive: {
    color: "#111827",
  },
  primaryButton: {
    backgroundColor: "#f97316",
    paddingVertical: 14,
    borderRadius: 18,
    alignItems: "center",
  },
  primaryButtonCompact: {
    backgroundColor: "#f97316",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
  },
  primaryButtonText: {
    color: "#111827",
    fontWeight: "800",
    fontSize: 15,
  },
  error: {
    color: "#fecaca",
    backgroundColor: "#7f1d1d",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
  },
  emptyCard: {
    backgroundColor: "#0f172a",
    borderRadius: 24,
    padding: 24,
    gap: 8,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#1e293b",
  },
  emptyTitle: {
    color: "#f8fafc",
    fontSize: 18,
    fontWeight: "700",
  },
  noteCard: {
    backgroundColor: "#0f172a",
    borderRadius: 22,
    padding: 18,
    gap: 8,
    borderWidth: 1,
    borderColor: "#1e293b",
  },
  noteTitle: {
    color: "#f8fafc",
    fontSize: 18,
    fontWeight: "700",
  },
  noteMeta: {
    color: "#94a3b8",
    fontSize: 12,
  },
  noteExcerpt: {
    color: "#cbd5e1",
    fontSize: 14,
    lineHeight: 20,
  },
  noteTags: {
    color: "#fdba74",
    fontSize: 13,
  },
});
