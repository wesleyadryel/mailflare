import { cookies, headers } from "next/headers";
import { getEnv } from "@/lib/cloudflare";
import { CLIENT_NAVIGATION_HEADER, DEFAULT_LOCALE, LOCALE_COOKIE, createTranslator, loadMessages, resolveLocale } from "./utils";
import type { Locale, Messages } from "./types";

/** The locale chosen in the preference cookie, for server code that must render in it. */
export async function getRequestLocale() {
	return resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
}

/** Server-side catalog load through the static assets binding; English when the catalog cannot be read. */
export async function loadServerMessages(locale: Locale): Promise<Partial<Messages> | undefined> {
	try {
		const assets = getEnv().ASSETS;
		return await loadMessages(locale, (path) => assets.fetch(new URL(path, "https://mailflare.local")));
	} catch (error) {
		console.warn(`Falling back to English: ${error instanceof Error ? error.message : error}`);
		return undefined;
	}
}

/**
 * The catalog the page's `LanguageProvider` starts with. An in-app navigation or link prefetch gets none: the
 * provider is already mounted and ignores it, and sending 150 KB again was most of that request's CPU time.
 */
export async function loadInitialMessages(locale: Locale): Promise<Partial<Messages> | undefined> {
	if (locale === DEFAULT_LOCALE || (await headers()).has(CLIENT_NAVIGATION_HEADER)) return undefined;
	return loadServerMessages(locale);
}

// For server components and route handlers; client components use `useLanguage()`.
export async function getServerTranslator() {
	const locale = await getRequestLocale();
	return createTranslator(locale, await loadServerMessages(locale));
}
