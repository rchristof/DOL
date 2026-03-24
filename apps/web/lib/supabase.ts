import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";

type SupabaseEnv = {
  url: string;
  publishableKey: string;
  serviceKey: string | null;
};

function readEnv(): SupabaseEnv {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY?.trim() ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ??
    "";
  const serviceKey =
    process.env.SUPABASE_SECRET_KEY?.trim() ??
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ??
    "";

  return {
    url,
    publishableKey,
    serviceKey: serviceKey || null,
  };
}

export function isSupabaseConfigured() {
  const env = readEnv();
  return Boolean(env.url && env.publishableKey && env.serviceKey);
}

export function getSupabaseBrowserConfig() {
  const env = readEnv();

  if (!env.url || !env.publishableKey) {
    throw new Error("Supabase browser env vars are missing.");
  }

  return {
    url: env.url,
    publishableKey: env.publishableKey,
  };
}

export function createSupabaseBrowserClient() {
  const { url, publishableKey } = getSupabaseBrowserConfig();

  return createClient(url, publishableKey, {
    auth: {
      autoRefreshToken: true,
      detectSessionInUrl: true,
      persistSession: true,
    },
  });
}

export function createSupabaseAdminClient() {
  const env = readEnv();

  if (!env.url || !env.serviceKey) {
    throw new Error("Supabase admin env vars are missing.");
  }

  return createClient(env.url, env.serviceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

export function createSupabaseAuthClient(accessToken?: string) {
  const { url, publishableKey } = getSupabaseBrowserConfig();
  const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined;

  return createClient(url, publishableKey, {
    global: headers ? { headers } : undefined,
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

function extractBearerToken(authorizationHeader: string | null) {
  if (!authorizationHeader?.startsWith("Bearer ")) {
    throw new Error("Missing bearer token.");
  }

  return authorizationHeader.slice("Bearer ".length).trim();
}

export async function getAuthenticatedSupabaseUser(authorizationHeader: string | null) {
  const accessToken = extractBearerToken(authorizationHeader);
  const supabase = createSupabaseAuthClient(accessToken);
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(accessToken);

  if (error || !user) {
    throw new Error(error?.message ?? "Invalid Supabase access token.");
  }

  return {
    accessToken,
    user,
  };
}

export type AuthenticatedSupabaseUser = {
  accessToken: string;
  user: User;
};

export type SupabaseAdminClient = SupabaseClient;
