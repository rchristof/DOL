import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { useVault } from "@/lib/vault/context";

export default function SyncScreen() {
  const vault = useVault();
  const relayConfigured = Boolean(vault.config?.relayUrl.trim());
  const relayProvisioned = Boolean(vault.config?.deviceId && vault.config?.deviceToken);

  if (vault.status === "setup") {
    return (
      <View style={styles.centered}>
        <Text style={styles.title}>No vault yet</Text>
        <Text style={styles.subtitle}>Create or connect a vault from the Notes tab first.</Text>
      </View>
    );
  }

  if (vault.status === "locked") {
    return (
      <View style={styles.centered}>
        <Text style={styles.title}>Vault locked</Text>
        <Text style={styles.subtitle}>Unlock it on the Notes tab to inspect sync status and device credentials.</Text>
      </View>
    );
  }

  const queueCount = vault.index?.queue.length ?? 0;

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <View style={styles.card}>
        <Text style={styles.eyebrow}>Encrypted relay</Text>
        <Text style={styles.title}>Device sync stays blind to note contents.</Text>
        <Text style={styles.subtitle}>
          {relayProvisioned
            ? "The server stores only encrypted blobs, revision counters, device IDs, and opaque hashes."
            : relayConfigured
              ? "This vault is local-first right now. The first sync will provision it on the relay with encrypted data only."
              : "Sync is currently disabled. Add a relay URL only when you want to connect this local vault to a server."}
        </Text>
      </View>

      {vault.error ? <Text style={styles.error}>{vault.error}</Text> : null}

      {vault.recoveryKey ? (
        <View style={[styles.card, styles.recoveryCard]}>
          <Text style={styles.recoveryTitle}>Save this recovery key now</Text>
          <Text style={styles.recoveryKey}>{vault.recoveryKey}</Text>
          <Text style={styles.subtitle}>
            It can provision a new device and unlock the wrapped vault key if the passphrase is lost.
          </Text>
          <Pressable onPress={vault.dismissRecoveryKey} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>I stored it safely</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Vault identity</Text>
        <Text style={styles.meta}>Internal sync ID</Text>
        <Text style={styles.value}>{vault.config?.vaultId}</Text>
        <Text style={styles.meta}>Device</Text>
        <Text style={styles.value}>{vault.config?.deviceName}</Text>
        <Text style={styles.meta}>Relay status</Text>
        <Text style={styles.value}>
          {relayProvisioned ? "Connected" : relayConfigured ? "Ready to connect on first sync" : "Local only"}
        </Text>
        <Text style={styles.meta}>Queued changes</Text>
        <Text style={styles.value}>{queueCount}</Text>
        <Text style={styles.meta}>Last sync</Text>
        <Text style={styles.value}>{vault.index?.lastSyncAt ? new Date(vault.index.lastSyncAt).toLocaleString() : "Never"}</Text>
      </View>

      <View style={styles.buttonRow}>
        <Pressable
          onPress={vault.syncNow}
          disabled={!relayConfigured || vault.status === "syncing"}
          style={[styles.primaryButton, (!relayConfigured || vault.status === "syncing") && styles.primaryButtonDisabled]}
        >
          <Text style={styles.primaryButtonText}>
            {vault.status === "syncing" ? "Syncing…" : relayProvisioned ? "Sync now" : "Enable sync now"}
          </Text>
        </Pressable>
        <Pressable onPress={vault.lock} style={styles.secondaryButton}>
          <Text style={styles.secondaryButtonText}>Lock vault</Text>
        </Pressable>
      </View>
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
    padding: 24,
    gap: 10,
    backgroundColor: "#020617",
  },
  card: {
    backgroundColor: "#0f172a",
    borderRadius: 24,
    padding: 18,
    gap: 10,
    borderWidth: 1,
    borderColor: "#1e293b",
  },
  recoveryCard: {
    borderColor: "#fb923c",
  },
  eyebrow: {
    color: "#fb923c",
    textTransform: "uppercase",
    letterSpacing: 1.2,
    fontSize: 12,
    fontWeight: "700",
  },
  title: {
    color: "#f8fafc",
    fontSize: 24,
    fontWeight: "700",
  },
  subtitle: {
    color: "#cbd5e1",
    fontSize: 15,
    lineHeight: 22,
  },
  sectionTitle: {
    color: "#f8fafc",
    fontSize: 18,
    fontWeight: "700",
  },
  meta: {
    color: "#94a3b8",
    fontSize: 12,
    textTransform: "uppercase",
    letterSpacing: 1,
    marginTop: 6,
  },
  value: {
    color: "#f8fafc",
    fontSize: 15,
  },
  recoveryTitle: {
    color: "#fed7aa",
    fontSize: 18,
    fontWeight: "700",
  },
  recoveryKey: {
    color: "#fff7ed",
    fontSize: 20,
    fontWeight: "800",
  },
  buttonRow: {
    flexDirection: "row",
    gap: 12,
  },
  primaryButton: {
    flex: 1,
    backgroundColor: "#f97316",
    paddingVertical: 14,
    borderRadius: 18,
    alignItems: "center",
  },
  primaryButtonDisabled: {
    opacity: 0.45,
  },
  primaryButtonText: {
    color: "#111827",
    fontWeight: "800",
  },
  secondaryButton: {
    borderRadius: 18,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#334155",
    backgroundColor: "#111827",
  },
  secondaryButtonText: {
    color: "#e2e8f0",
    fontWeight: "700",
  },
  error: {
    color: "#fecaca",
    backgroundColor: "#7f1d1d",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
  },
});
