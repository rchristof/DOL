export const workspaceOverview = {
  name: "DOL",
  headline: "One workspace, two apps, shared code from day one.",
  description: "Base pronta com Next.js no web, Expo no mobile e um pacote compartilhado para acelerar o que vier depois.",
} as const;

export const workspaceApps = [
  {
    name: "Web",
    tech: "Next.js 16 + React 19",
    path: "apps/web",
  },
  {
    name: "Mobile",
    tech: "Expo SDK 55 + React Native",
    path: "apps/mobile",
  },
  {
    name: "Shared",
    tech: "Pacote TypeScript reutilizavel",
    path: "packages/shared",
  },
] as const;

export const workspaceCommands = [
  {
    label: "Rodar web",
    value: "pnpm dev:web",
  },
  {
    label: "Rodar mobile",
    value: "pnpm dev:mobile",
  },
  {
    label: "Rodar os dois",
    value: "pnpm dev",
  },
  {
    label: "Validar tipos",
    value: "pnpm typecheck",
  },
] as const;
