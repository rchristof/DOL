import { RelayStoreError } from "@/lib/relay-store";
import { getAuthenticatedSupabaseUser, isSupabaseConfigured } from "@/lib/supabase";

export async function requireRouteUser(request: Request) {
  if (!isSupabaseConfigured()) {
    return null;
  }

  try {
    const authenticated = await getAuthenticatedSupabaseUser(request.headers.get("authorization"));

    return {
      userId: authenticated.user.id,
      email: authenticated.user.email ?? null,
      accessToken: authenticated.accessToken,
    };
  } catch (error) {
    throw new RelayStoreError(error instanceof Error ? error.message : "Authentication failed.", 401);
  }
}
