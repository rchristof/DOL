import { NextResponse } from "next/server";

import type { SyncPullRequest } from "@dol/shared/types";

import { RelayStoreError, pullSync } from "@/lib/relay-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as SyncPullRequest;
    const response = await pullSync(body);
    return NextResponse.json(response);
  } catch (error) {
    if (error instanceof RelayStoreError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    return NextResponse.json({ error: "Unexpected relay error." }, { status: 500 });
  }
}
