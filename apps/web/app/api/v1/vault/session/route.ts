import { NextResponse } from "next/server";

import { RelayStoreError, getVaultSession } from "@/lib/relay-store";
import { requireRouteUser } from "@/lib/route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const routeUser = await requireRouteUser(request);

    if (!routeUser) {
      return NextResponse.json(
        {
          userId: null,
          email: null,
          vaultId: null,
          displayName: null,
          createdAt: null,
        },
        { status: 200 },
      );
    }

    const session = await getVaultSession(routeUser.userId);

    return NextResponse.json({
      userId: routeUser.userId,
      email: routeUser.email,
      vaultId: session.vaultId,
      displayName: session.displayName,
      createdAt: session.createdAt,
    });
  } catch (error) {
    if (error instanceof RelayStoreError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    return NextResponse.json({ error: "Unexpected relay error." }, { status: 500 });
  }
}
