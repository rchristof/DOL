"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

import type {
  BrowserNoteSummary,
  BrowserVaultAccountSession,
  BrowserVaultConfig,
  BrowserVaultIndex,
} from "@/lib/browser-vault";

import styles from "./page.module.css";

type WorkspaceSection = "dashboard" | "notes" | "planner" | "nutrition";

type PlannerTask = {
  id: string;
  title: string;
  scheduledFor: string;
  lane: string;
  completed: boolean;
  createdAt: string;
};

type NutritionEntry = {
  id: string;
  label: string;
  meal: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  loggedAt: string;
};

const NAV_ITEMS: Array<{
  href: string;
  label: string;
  section: WorkspaceSection;
  caption: string;
}> = [
  { href: "/", label: "Dashboard", section: "dashboard", caption: "overview" },
  { href: "/notes", label: "Notes", section: "notes", caption: "markdown vault" },
  { href: "/planner", label: "Calendar + To-do", section: "planner", caption: "plan the week" },
  { href: "/nutrition", label: "Nutrition", section: "nutrition", caption: "fuel tracking" },
];

function now() {
  return new Date().toISOString();
}

function createLocalId(prefix: string) {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }

  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeScope(scope?: string | null) {
  const trimmed = scope?.trim();

  if (!trimmed) {
    return "guest";
  }

  return trimmed.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function buildFeatureKey(feature: string, scope?: string | null) {
  return `dol.web.${feature}.${normalizeScope(scope)}`;
}

function readLocalJson<T>(key: string, fallback: T) {
  if (typeof window === "undefined" || !window.localStorage) {
    return fallback;
  }

  const raw = window.localStorage.getItem(key);

  if (!raw?.trim()) {
    return fallback;
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocalJson(key: string, value: unknown) {
  if (typeof window === "undefined" || !window.localStorage) {
    return;
  }

  window.localStorage.setItem(key, JSON.stringify(value));
}

function getLocalDateValue(date = new Date()) {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 10);
}

function formatDateLabel(value: string) {
  if (!value) {
    return "No date";
  }

  return new Date(`${value}T12:00:00`).toLocaleDateString();
}

function getActiveSection(pathname: string): WorkspaceSection {
  if (pathname.startsWith("/notes")) {
    return "notes";
  }

  if (pathname.startsWith("/planner")) {
    return "planner";
  }

  if (pathname.startsWith("/nutrition")) {
    return "nutrition";
  }

  return "dashboard";
}

type VaultWorkspaceProps = {
  accountSession: BrowserVaultAccountSession | null;
  config: BrowserVaultConfig | null;
  error: string | null;
  draftBody: string;
  draftTags: string;
  draftTitle: string;
  filteredNotes: BrowserNoteSummary[];
  index: BrowserVaultIndex | null;
  isSyncing: boolean;
  onClearRecoveryKey: () => void;
  onCreateNote: () => void;
  onDeleteNote: () => void;
  onDraftBodyChange: (value: string) => void;
  onDraftTagsChange: (value: string) => void;
  onDraftTitleChange: (value: string) => void;
  onLock: () => void;
  onSaveNote: () => void;
  onSearchChange: (value: string) => void;
  onSelectNote: (noteId: string) => void;
  onSignOut?: () => void;
  onSyncNow: () => void;
  recoveryKey: string | null;
  relayConnected: boolean;
  search: string;
  selectedSummary: BrowserNoteSummary | null;
  storageUserId: string | null;
};

export default function VaultWorkspace({
  accountSession,
  config,
  error,
  draftBody,
  draftTags,
  draftTitle,
  filteredNotes,
  index,
  isSyncing,
  onClearRecoveryKey,
  onCreateNote,
  onDeleteNote,
  onDraftBodyChange,
  onDraftTagsChange,
  onDraftTitleChange,
  onLock,
  onSaveNote,
  onSearchChange,
  onSelectNote,
  onSignOut,
  onSyncNow,
  recoveryKey,
  relayConnected,
  search,
  selectedSummary,
  storageUserId,
}: VaultWorkspaceProps) {
  const pathname = usePathname();
  const activeSection = getActiveSection(pathname);
  const [plannerTasks, setPlannerTasks] = useState<PlannerTask[]>([]);
  const [plannerReady, setPlannerReady] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDate, setTaskDate] = useState(getLocalDateValue());
  const [taskLane, setTaskLane] = useState("focus");
  const [nutritionEntries, setNutritionEntries] = useState<NutritionEntry[]>([]);
  const [nutritionReady, setNutritionReady] = useState(false);
  const [mealLabel, setMealLabel] = useState("");
  const [mealType, setMealType] = useState("Breakfast");
  const [mealCalories, setMealCalories] = useState("420");
  const [mealProtein, setMealProtein] = useState("28");
  const [mealCarbs, setMealCarbs] = useState("34");
  const [mealFat, setMealFat] = useState("16");

  const plannerStorageKey = buildFeatureKey("planner.tasks", storageUserId);
  const nutritionStorageKey = buildFeatureKey("nutrition.entries", storageUserId);
  const notesCount = index?.notes.length ?? 0;
  const pendingChanges = index?.queue.length ?? 0;
  const openTasks = plannerTasks.filter((task) => !task.completed);
  const tasksDueToday = plannerTasks.filter((task) => task.scheduledFor === getLocalDateValue());
  const completedToday = plannerTasks.filter((task) => task.completed).length;
  const todayCalories = nutritionEntries.reduce((total, entry) => total + entry.calories, 0);
  const todayProtein = nutritionEntries.reduce((total, entry) => total + entry.protein, 0);
  const todayCarbs = nutritionEntries.reduce((total, entry) => total + entry.carbs, 0);
  const todayFat = nutritionEntries.reduce((total, entry) => total + entry.fat, 0);
  const recentNotes = index?.notes.slice(0, 4) ?? [];

  useEffect(() => {
    setPlannerTasks(readLocalJson<PlannerTask[]>(plannerStorageKey, []));
    setNutritionEntries(readLocalJson<NutritionEntry[]>(nutritionStorageKey, []));
    setPlannerReady(true);
    setNutritionReady(true);
  }, [plannerStorageKey, nutritionStorageKey]);

  useEffect(() => {
    if (!plannerReady) {
      return;
    }

    writeLocalJson(plannerStorageKey, plannerTasks);
  }, [plannerReady, plannerStorageKey, plannerTasks]);

  useEffect(() => {
    if (!nutritionReady) {
      return;
    }

    writeLocalJson(nutritionStorageKey, nutritionEntries);
  }, [nutritionEntries, nutritionReady, nutritionStorageKey]);

  function addPlannerTask() {
    if (!taskTitle.trim()) {
      return;
    }

    setPlannerTasks((current) => [
      {
        id: createLocalId("task"),
        title: taskTitle.trim(),
        scheduledFor: taskDate,
        lane: taskLane,
        completed: false,
        createdAt: now(),
      },
      ...current,
    ]);
    setTaskTitle("");
  }

  function togglePlannerTask(taskId: string) {
    setPlannerTasks((current) =>
      current.map((task) =>
        task.id === taskId
          ? {
              ...task,
              completed: !task.completed,
            }
          : task,
      ),
    );
  }

  function removePlannerTask(taskId: string) {
    setPlannerTasks((current) => current.filter((task) => task.id !== taskId));
  }

  function addNutritionEntry() {
    if (!mealLabel.trim()) {
      return;
    }

    setNutritionEntries((current) => [
      {
        id: createLocalId("meal"),
        label: mealLabel.trim(),
        meal: mealType,
        calories: Number(mealCalories) || 0,
        protein: Number(mealProtein) || 0,
        carbs: Number(mealCarbs) || 0,
        fat: Number(mealFat) || 0,
        loggedAt: now(),
      },
      ...current,
    ]);
    setMealLabel("");
  }

  function removeNutritionEntry(entryId: string) {
    setNutritionEntries((current) => current.filter((entry) => entry.id !== entryId));
  }

  function renderDashboard() {
    return (
      <>
        <section className={styles.panel}>
          <p className={styles.eyebrow}>Dashboard</p>
          <h1 className={styles.heroTitle}>Your local-first command center.</h1>
          <p className={styles.subtitle}>
            Notes stay canonical, sync stays encrypted, and the rest of your day now lives in the same workspace.
          </p>

          <div className={styles.summaryGrid}>
            <article className={styles.summaryCard}>
              <span className={styles.summaryLabel}>Vault notes</span>
              <strong className={styles.summaryValue}>{notesCount}</strong>
              <p className={styles.helperText}>Recent thinking and reference material.</p>
            </article>
            <article className={styles.summaryCard}>
              <span className={styles.summaryLabel}>Pending sync</span>
              <strong className={styles.summaryValue}>{pendingChanges}</strong>
              <p className={styles.helperText}>Encrypted updates waiting for the relay.</p>
            </article>
            <article className={styles.summaryCard}>
              <span className={styles.summaryLabel}>Open tasks</span>
              <strong className={styles.summaryValue}>{openTasks.length}</strong>
              <p className={styles.helperText}>Tasks still asking for attention this week.</p>
            </article>
            <article className={styles.summaryCard}>
              <span className={styles.summaryLabel}>Calories logged</span>
              <strong className={styles.summaryValue}>{todayCalories}</strong>
              <p className={styles.helperText}>Nutrition snapshot from your latest entries.</p>
            </article>
          </div>
        </section>

        <div className={styles.dashboardGrid}>
          <section className={styles.panel}>
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>Quick jump</p>
                <h2 className={styles.sectionTitle}>Move through the day</h2>
              </div>
            </div>

            <div className={styles.quickGrid}>
              <Link href="/notes" className={styles.quickLink}>
                <strong>Open notes</strong>
                <span>Write or refine markdown documents in your vault.</span>
              </Link>
              <Link href="/planner" className={styles.quickLink}>
                <strong>Plan calendar + to-do</strong>
                <span>See what is due today and shape the rest of the week.</span>
              </Link>
              <Link href="/nutrition" className={styles.quickLink}>
                <strong>Log nutrition</strong>
                <span>Capture meals and keep a quick macro total in view.</span>
              </Link>
            </div>
          </section>

          <section className={styles.panel}>
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>Recent notes</p>
                <h2 className={styles.sectionTitle}>Latest markdown edits</h2>
              </div>
              <Link href="/notes" className={styles.inlineLink}>
                View all
              </Link>
            </div>

            <div className={styles.stackList}>
              {recentNotes.length === 0 ? (
                <div className={styles.emptyCard}>
                  <p className={styles.emptyTitle}>No notes yet</p>
                  <p className={styles.helperText}>Create the first note and it will appear here.</p>
                </div>
              ) : (
                recentNotes.map((note) => (
                  <Link
                    href="/notes"
                    key={note.noteId}
                    className={styles.quickLink}
                    onClick={() => onSelectNote(note.noteId)}
                  >
                    <strong>{note.title}</strong>
                    <span>{new Date(note.updatedAt).toLocaleString()}</span>
                  </Link>
                ))
              )}
            </div>
          </section>

          <section className={styles.panel}>
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>Planner pulse</p>
                <h2 className={styles.sectionTitle}>Today and next</h2>
              </div>
            </div>

            <div className={styles.stackList}>
              <div className={styles.metricRow}>
                <span>Tasks due today</span>
                <strong>{tasksDueToday.length}</strong>
              </div>
              <div className={styles.metricRow}>
                <span>Tasks completed</span>
                <strong>{completedToday}</strong>
              </div>
              <div className={styles.metricRow}>
                <span>Next calendar anchor</span>
                <strong>{openTasks[0] ? formatDateLabel(openTasks[0].scheduledFor) : "Free"}</strong>
              </div>
            </div>
          </section>

          <section className={styles.panel}>
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>Nutrition pulse</p>
                <h2 className={styles.sectionTitle}>Macros at a glance</h2>
              </div>
            </div>

            <div className={styles.macroGrid}>
              <div className={styles.macroCard}>
                <span>Protein</span>
                <strong>{todayProtein}g</strong>
              </div>
              <div className={styles.macroCard}>
                <span>Carbs</span>
                <strong>{todayCarbs}g</strong>
              </div>
              <div className={styles.macroCard}>
                <span>Fat</span>
                <strong>{todayFat}g</strong>
              </div>
            </div>
          </section>
        </div>
      </>
    );
  }

  function renderNotes() {
    return (
      <div className={styles.notesWorkspace}>
        <section className={styles.panel}>
          <div className={styles.sectionHeading}>
            <div>
              <p className={styles.eyebrow}>Notes</p>
              <h1 className={styles.title}>Your markdown vault</h1>
            </div>
            <div className={styles.toolbarRow}>
              <button type="button" className={styles.primaryButton} onClick={onCreateNote}>
                New note
              </button>
              <button type="button" className={styles.ghostButton} onClick={onSyncNow}>
                {isSyncing ? "Syncing…" : relayConnected ? "Sync now" : "Enable sync"}
              </button>
            </div>
          </div>

          <label className={styles.field}>
            <span className={styles.fieldLabel}>Search</span>
            <input
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Title, excerpt, tag…"
              className={styles.input}
            />
          </label>

          <div className={styles.noteList}>
            {filteredNotes.length === 0 ? (
              <div className={styles.emptyCard}>
                <p className={styles.emptyTitle}>No notes in this view</p>
                <p className={styles.helperText}>Create a new note or clear the search to see everything again.</p>
              </div>
            ) : (
              filteredNotes.map((note) => (
                <button
                  type="button"
                  key={note.noteId}
                  className={`${styles.noteCard} ${selectedSummary?.noteId === note.noteId ? styles.noteCardActive : ""}`}
                  onClick={() => onSelectNote(note.noteId)}
                >
                  <strong>{note.title}</strong>
                  <span>{new Date(note.updatedAt).toLocaleString()}</span>
                  {note.excerpt ? <p>{note.excerpt}</p> : null}
                  {note.tags.length > 0 ? <small>#{note.tags.join(" #")}</small> : null}
                </button>
              ))
            )}
          </div>
        </section>

        <section className={styles.panel}>
          {selectedSummary ? (
            <div className={styles.editorStack}>
              <div className={styles.sectionHeading}>
                <div>
                  <p className={styles.eyebrow}>Editor</p>
                  <h2 className={styles.sectionTitle}>{selectedSummary.title}</h2>
                </div>
              </div>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Title</span>
                <input value={draftTitle} onChange={(event) => onDraftTitleChange(event.target.value)} className={styles.input} />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Tags</span>
                <input
                  value={draftTags}
                  onChange={(event) => onDraftTagsChange(event.target.value)}
                  placeholder="journal, ideas, focus"
                  className={styles.input}
                />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Markdown</span>
                <textarea
                  value={draftBody}
                  onChange={(event) => onDraftBodyChange(event.target.value)}
                  className={`${styles.input} ${styles.textarea}`}
                />
              </label>

              <div className={styles.toolbarRow}>
                <button type="button" className={styles.primaryButton} onClick={onSaveNote}>
                  Save note
                </button>
                <button type="button" className={styles.deleteButton} onClick={onDeleteNote}>
                  Delete
                </button>
              </div>
            </div>
          ) : (
            <div className={styles.emptyEditor}>
              <p className={styles.emptyTitle}>Choose a note</p>
              <p className={styles.helperText}>Select one from the left or create a fresh note to start writing.</p>
            </div>
          )}
        </section>
      </div>
    );
  }

  function renderPlanner() {
    return (
      <div className={styles.featureGrid}>
        <section className={styles.panel}>
          <p className={styles.eyebrow}>Calendar + To-do</p>
          <h1 className={styles.title}>Plan the week without leaving the vault.</h1>
          <p className={styles.subtitle}>
            This is the first local-first planner shell. We can move it into markdown-backed entities next.
          </p>

          <div className={styles.formStack}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Task title</span>
              <input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} className={styles.input} />
            </label>
            <div className={styles.formRow}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Scheduled for</span>
                <input type="date" value={taskDate} onChange={(event) => setTaskDate(event.target.value)} className={styles.input} />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Lane</span>
                <select value={taskLane} onChange={(event) => setTaskLane(event.target.value)} className={styles.input}>
                  <option value="focus">Focus</option>
                  <option value="admin">Admin</option>
                  <option value="health">Health</option>
                  <option value="personal">Personal</option>
                </select>
              </label>
            </div>
            <button type="button" className={styles.primaryButton} onClick={addPlannerTask}>
              Add to planner
            </button>
          </div>
        </section>

        <section className={styles.panel}>
          <div className={styles.sectionHeading}>
            <div>
              <p className={styles.eyebrow}>Today</p>
              <h2 className={styles.sectionTitle}>Tasks in motion</h2>
            </div>
            <span className={styles.badge}>{tasksDueToday.length} due today</span>
          </div>

          <div className={styles.stackList}>
            {plannerTasks.length === 0 ? (
              <div className={styles.emptyCard}>
                <p className={styles.emptyTitle}>No tasks yet</p>
                <p className={styles.helperText}>Add the first task and the planner will start filling out.</p>
              </div>
            ) : (
              plannerTasks.map((task) => (
                <div key={task.id} className={`${styles.taskRow} ${task.completed ? styles.taskRowDone : ""}`}>
                  <button type="button" className={styles.taskToggle} onClick={() => togglePlannerTask(task.id)}>
                    {task.completed ? "Done" : "Open"}
                  </button>
                  <div className={styles.taskMeta}>
                    <strong>{task.title}</strong>
                    <span>
                      {formatDateLabel(task.scheduledFor)} · {task.lane}
                    </span>
                  </div>
                  <button type="button" className={styles.ghostButton} onClick={() => removePlannerTask(task.id)}>
                    Remove
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    );
  }

  function renderNutrition() {
    return (
      <div className={styles.featureGrid}>
        <section className={styles.panel}>
          <p className={styles.eyebrow}>Nutrition</p>
          <h1 className={styles.title}>Track what is fueling the week.</h1>
          <p className={styles.subtitle}>
            Start with a lean local log now, then we can evolve this into meal templates, goals and recurring habits.
          </p>

          <div className={styles.formStack}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Meal label</span>
              <input value={mealLabel} onChange={(event) => setMealLabel(event.target.value)} className={styles.input} />
            </label>
            <div className={styles.formRow}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Meal</span>
                <select value={mealType} onChange={(event) => setMealType(event.target.value)} className={styles.input}>
                  <option>Breakfast</option>
                  <option>Lunch</option>
                  <option>Dinner</option>
                  <option>Snack</option>
                </select>
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Calories</span>
                <input value={mealCalories} onChange={(event) => setMealCalories(event.target.value)} className={styles.input} />
              </label>
            </div>
            <div className={styles.formRow}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Protein</span>
                <input value={mealProtein} onChange={(event) => setMealProtein(event.target.value)} className={styles.input} />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Carbs</span>
                <input value={mealCarbs} onChange={(event) => setMealCarbs(event.target.value)} className={styles.input} />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Fat</span>
                <input value={mealFat} onChange={(event) => setMealFat(event.target.value)} className={styles.input} />
              </label>
            </div>
            <button type="button" className={styles.primaryButton} onClick={addNutritionEntry}>
              Log meal
            </button>
          </div>
        </section>

        <section className={styles.panel}>
          <div className={styles.sectionHeading}>
            <div>
              <p className={styles.eyebrow}>Macro total</p>
              <h2 className={styles.sectionTitle}>Today&apos;s intake</h2>
            </div>
            <span className={styles.badge}>{nutritionEntries.length} entries</span>
          </div>

          <div className={styles.macroGrid}>
            <div className={styles.macroCard}>
              <span>Calories</span>
              <strong>{todayCalories}</strong>
            </div>
            <div className={styles.macroCard}>
              <span>Protein</span>
              <strong>{todayProtein}g</strong>
            </div>
            <div className={styles.macroCard}>
              <span>Carbs</span>
              <strong>{todayCarbs}g</strong>
            </div>
            <div className={styles.macroCard}>
              <span>Fat</span>
              <strong>{todayFat}g</strong>
            </div>
          </div>

          <div className={styles.stackList}>
            {nutritionEntries.length === 0 ? (
              <div className={styles.emptyCard}>
                <p className={styles.emptyTitle}>No meals logged yet</p>
                <p className={styles.helperText}>Add the first entry and the nutrition timeline will start here.</p>
              </div>
            ) : (
              nutritionEntries.map((entry) => (
                <div key={entry.id} className={styles.entryRow}>
                  <div className={styles.taskMeta}>
                    <strong>
                      {entry.meal} · {entry.label}
                    </strong>
                    <span>
                      {entry.calories} kcal · {entry.protein}P / {entry.carbs}C / {entry.fat}F
                    </span>
                  </div>
                  <button type="button" className={styles.ghostButton} onClick={() => removeNutritionEntry(entry.id)}>
                    Remove
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    );
  }

  return (
    <main className={styles.appShell}>
      <aside className={styles.navPanel}>
        <section className={styles.panel}>
          <p className={styles.eyebrow}>DOL Web</p>
          <h1 className={styles.title}>Your local-first workspace</h1>
          <p className={styles.helperText}>
            {accountSession?.email ? `Signed in as ${accountSession.email}.` : "Working locally in this browser."}
          </p>

          <nav className={styles.navList}>
            {NAV_ITEMS.map((item) => (
              <Link
                href={item.href}
                key={item.href}
                className={`${styles.navLink} ${activeSection === item.section ? styles.navLinkActive : ""}`}
              >
                <strong>{item.label}</strong>
                <span>{item.caption}</span>
              </Link>
            ))}
          </nav>
        </section>

        <section className={styles.panel}>
          <p className={styles.eyebrow}>Sync</p>
          <h2 className={styles.sectionTitle}>{relayConnected ? "Connected" : "Local-first mode"}</h2>
          <p className={styles.helperText}>
            {relayConnected
              ? `${pendingChanges} change(s) waiting for sync or already staged for the relay.`
              : "The workspace is still usable offline. Sync comes online when this device is provisioned."}
          </p>

          <div className={styles.toolbarRow}>
            <button type="button" className={styles.primaryButton} onClick={onSyncNow}>
              {isSyncing ? "Syncing…" : relayConnected ? "Sync now" : "Enable sync"}
            </button>
            <button type="button" className={styles.ghostButton} onClick={onLock}>
              Lock vault
            </button>
            {onSignOut ? (
              <button type="button" className={styles.ghostButton} onClick={onSignOut}>
                Sign out
              </button>
            ) : null}
          </div>
        </section>
      </aside>

      <section className={styles.mainColumn}>
        {error ? <p className={styles.error}>{error}</p> : null}

        {activeSection === "dashboard" ? null : (
          <section className={styles.panel}>
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>Workspace status</p>
                <h2 className={styles.sectionTitle}>
                  {notesCount} notes · {openTasks.length} open tasks · {nutritionEntries.length} meals logged
                </h2>
              </div>
              <span className={styles.badge}>
                {config?.deviceName ?? "This browser"} · {index?.lastSyncAt ? "Synced" : "Never synced"}
              </span>
            </div>
          </section>
        )}

        {activeSection === "dashboard" ? renderDashboard() : null}
        {activeSection === "notes" ? renderNotes() : null}
        {activeSection === "planner" ? renderPlanner() : null}
        {activeSection === "nutrition" ? renderNutrition() : null}

        {recoveryKey ? (
          <section className={`${styles.panel} ${styles.recoveryPanel}`}>
            <p className={styles.eyebrow}>Recovery key</p>
            <h2 className={styles.sectionTitle}>Store this before you continue.</h2>
            <p className={styles.recoveryKey}>{recoveryKey}</p>
            <div className={styles.toolbarRow}>
              <button type="button" className={styles.ghostButton} onClick={onClearRecoveryKey}>
                I saved it
              </button>
            </div>
          </section>
        ) : null}
      </section>
    </main>
  );
}
