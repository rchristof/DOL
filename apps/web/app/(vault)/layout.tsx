import type { ReactNode } from "react";

import VaultApp from "../vault-app";

export default function VaultLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <>
      {children}
      <VaultApp />
    </>
  );
}
