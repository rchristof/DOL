import { workspaceApps, workspaceCommands, workspaceOverview } from "@dol/shared";
import styles from "./page.module.css";

export default function Home() {
  return (
    <main className={styles.page}>
      <section className={styles.hero}>
        <span className={styles.badge}>Monorepo ready</span>
        <h1>{workspaceOverview.headline}</h1>
        <p>{workspaceOverview.description}</p>

        <div className={styles.ctas}>
          <a className={styles.primary} href="https://nextjs.org/docs" target="_blank" rel="noreferrer">
            Ver docs do Next.js
          </a>
          <a className={styles.secondary} href="https://docs.expo.dev/" target="_blank" rel="noreferrer">
            Ver docs do Expo
          </a>
        </div>
      </section>

      <section className={styles.grid}>
        <div className={styles.panel}>
          <p className={styles.eyebrow}>Estrutura</p>
          <ul className={styles.list}>
            {workspaceApps.map((app) => (
              <li key={app.path} className={styles.listItem}>
                <strong>{app.name}</strong>
                <span>{app.tech}</span>
                <code>{app.path}</code>
              </li>
            ))}
          </ul>
        </div>

        <div className={styles.panel}>
          <p className={styles.eyebrow}>Comandos</p>
          <ul className={styles.list}>
            {workspaceCommands.map((command) => (
              <li key={command.value} className={styles.listItem}>
                <strong>{command.label}</strong>
                <code>{command.value}</code>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </main>
  );
}
