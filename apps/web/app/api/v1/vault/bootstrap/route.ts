import { NextResponse } from "next/server";

import type { VaultBootstrapRequest } from "@dol/shared/types";

import { RelayStoreError, bootstrapVault } from "@/lib/relay-store";
import { requireRouteUser } from "@/lib/route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const routeUser = await requireRouteUser(request);
    const body = (await request.json()) as VaultBootstrapRequest;
    const response = await bootstrapVault(body, routeUser ? { userId: routeUser.userId } : undefined);
    return NextResponse.json(response, { status: 201 });
  } catch (error) {
    if (error instanceof RelayStoreError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    return NextResponse.json({ error: "Unexpected relay error." }, { status: 500 });
  }
}
