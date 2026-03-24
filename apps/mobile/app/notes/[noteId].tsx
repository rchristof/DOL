import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

import { useVault } from "@/lib/vault/context";

function Field({
  label,
  value,
  onChangeText,
  multiline,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  multiline?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        multiline={multiline}
        placeholderTextColor="#64748b"
        style={[styles.input, multiline && styles.inputMultiline]}
      />
    </View>
  );
}

export default function NoteEditorScreen() {
  const router = useRouter();
  const { noteId } = useLocalSearchParams<{ noteId: string }>();
  const vault = useVault();
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [body, setBody] = useState("");
  const [status, setStatus] = useState("Loading note…");

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (!noteId) {
        return;
      }

      try {
        const note = await vault.loadNote(noteId);

        if (cancelled) {
          return;
        }

        setTitle(note.frontmatter.title);
        setTags(note.frontmatter.tags.join(", "));
        setBody(note.body);
        setStatus("");
      } catch (error) {
        if (!cancelled) {
          setStatus(error instanceof Error ? error.message : "Unable to load this note.");
        }
      }
    }

    load();

    return () => {
      cancelled = true;
    };
  }, [noteId, vault]);

  async function handleSave() {
    if (!noteId) {
      return;
    }

    await vault.saveNote({
      noteId,
      title,
      body,
      tags: tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    });

    router.back();
  }

  async function handleDelete() {
    if (!noteId) {
      return;
    }

    await vault.deleteNote(noteId);
    router.back();
  }

  return (
    <>
      <Stack.Screen options={{ title: "Edit note" }} />
      <ScrollView contentContainerStyle={styles.screen}>
        {status ? <Text style={styles.status}>{status}</Text> : null}

        <Field label="Title" value={title} onChangeText={setTitle} />
        <Field label="Tags" value={tags} onChangeText={setTags} />
        <Field label="Markdown" value={body} onChangeText={setBody} multiline />

        <View style={styles.buttonRow}>
          <Pressable onPress={handleSave} style={styles.primaryButton}>
            <Text style={styles.primaryButtonText}>Save note</Text>
          </Pressable>
          <Pressable onPress={handleDelete} style={styles.deleteButton}>
            <Text style={styles.deleteButtonText}>Delete</Text>
          </Pressable>
        </View>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  screen: {
    padding: 20,
    gap: 18,
    backgroundColor: "#020617",
    minHeight: "100%",
  },
  status: {
    color: "#cbd5e1",
  },
  field: {
    gap: 8,
  },
  label: {
    color: "#e2e8f0",
    fontSize: 14,
    fontWeight: "600",
  },
  input: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "#334155",
    backgroundColor: "#0f172a",
    color: "#f8fafc",
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  inputMultiline: {
    minHeight: 280,
    textAlignVertical: "top",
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
  primaryButtonText: {
    color: "#111827",
    fontWeight: "800",
  },
  deleteButton: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "#7f1d1d",
    backgroundColor: "#450a0a",
    alignItems: "center",
  },
  deleteButtonText: {
    color: "#fecaca",
    fontWeight: "700",
  },
});
