import { ClaixConfigError } from "./errors.js";
import type { ClaixMode, ResolvedMode } from "./types.js";

export const DEFAULT_CLOUD_ORIGIN = "https://www.claix.dev";
export const DEFAULT_CORE_ORIGIN = "http://127.0.0.1:8787";
export const DEFAULT_TIMEOUT_MS = 15_000;
export const SDK_VERSION = "2.0.0";
export const USER_AGENT = `claix-typescript/${SDK_VERSION}`;

export type ResolvedConfig = {
  mode: ResolvedMode;
  origin: string;
  apiKey: string | null;
  adminKey: string | null;
  connectionId: string | null;
  timeout: number;
  maxRetries: number;
  cloudStyle: "public" | "functions";
};

function stripSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function hostOf(url: URL): string {
  return url.hostname.toLowerCase();
}

export function isCloudHost(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    const host = hostOf(url);
    const path = url.pathname.toLowerCase();
    if (host === "claix.dev" || host === "www.claix.dev") return true;
    if (host.endsWith(".supabase.co")) return true;
    if (path.includes("/functions/v1")) return true;
    return false;
  } catch {
    return false;
  }
}

export function isCoreHost(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    const host = hostOf(url);
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
    return !isCloudHost(baseUrl);
  } catch {
    return false;
  }
}

export function resolveMode(mode: ClaixMode | undefined, baseUrl: string | undefined): ResolvedMode {
  if (mode === "cloud" || mode === "core") return mode;
  if (!baseUrl) return "cloud";
  return isCloudHost(baseUrl) ? "cloud" : "core";
}

export function resolveOrigin(mode: ResolvedMode, baseUrl: string | undefined): { origin: string; cloudStyle: "public" | "functions" } {
  if (!baseUrl) {
    return { origin: mode === "cloud" ? DEFAULT_CLOUD_ORIGIN : DEFAULT_CORE_ORIGIN, cloudStyle: "public" };
  }
  const trimmed = stripSlash(baseUrl);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ClaixConfigError(`baseUrl is not a valid URL: ${trimmed}`);
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (mode === "cloud" && (url.hostname.endsWith(".supabase.co") || path.includes("/functions/v1"))) {
    const origin = path.endsWith("/functions/v1") ? trimmed : `${url.origin}/functions/v1`;
    return { origin: stripSlash(origin), cloudStyle: "functions" };
  }
  if (path.endsWith("/api")) {
    return { origin: stripSlash(`${url.origin}${path.slice(0, -4)}`) || url.origin, cloudStyle: "public" };
  }
  return { origin: trimmed, cloudStyle: "public" };
}

export function readEnv(name: string): string | undefined {
  const value = typeof process !== "undefined" ? process.env?.[name] : undefined;
  return value && value.trim() ? value.trim() : undefined;
}
