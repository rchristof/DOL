import { NextResponse } from "next/server";

import type { SyncPushRequest } from "@dol/shared/types";

import { RelayStoreError, pushSync } from "@/lib/relay-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as SyncPushRequest;
    const response = await pushSync(body);
    return NextResponse.json(response);
  } catch (error) {
    if (error instanceof RelayStoreError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    return NextResponse.json({ error: "Unexpected relay error." }, { status: 500 });
  }
}
