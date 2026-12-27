import { getLandingPath } from "@/lib/apps/landing";
import { getUserFromSession } from "@/lib/auth/session";
import { getBranding } from "@/lib/branding/service";
import { LOCALE_COOKIE, resolveLocale } from "@/lib/i18n/utils";
import { getSessionTokenFromRequest } from "@/lib/realtime/utils";
import { getSecurityHeaders } from "@/lib/security/headers";
import { fillAppShell, isDocumentRequest, matchAppShellRoute, parseAppShell, readCookie, serializeAppShell } from "./utils";

const STORAGE_PREFIX = "app-shell/";

type Render = (request: Request) => Promise<Response>;

/**
 * Answers full page loads of the signed-in app without server rendering.
 *
 * Rendering one of these pages costs 30-50 ms of CPU, against the 10 ms a request gets on Workers Free, and only
 * produces the splash screen `AuthGuard` shows until the browser has checked the session. That HTML depends on
 * the route, the language, the branding and the build, so it is rendered once per combination and kept in object
 * storage (the Cache API does nothing on workers.dev). Everything else goes to `render` untouched.
 */
export async function serveAppShell(request: Request, env: CloudflareEnv, ctx: Pick<ExecutionContext, "waitUntil">, render: Render, buildId: string | undefined): Promise<Response> {
	if (!buildId || !isDocumentRequest(request)) return render(request);
	const url = new URL(request.url);
	if (url.pathname === "/") return (await redirectSignedIn(request, env)) ?? render(request);
	const route = url.search ? null : matchAppShellRoute(url.pathname);
	if (!route) return render(request);

	const locale = resolveLocale(readCookie(request, LOCALE_COOKIE));
	const { appName, hasCustomIcon, canCustomizeBranding } = await getBranding(env);
	const version = JSON.stringify([buildId, appName, hasCustomIcon, canCustomizeBranding]);
	const key = `${STORAGE_PREFIX}${locale}${route.path}`;

	const stored = await readShell(env, key);
	if (stored?.version === version) return new Response(fillAppShell(stored.html, route.ids), { headers: stored.headers });

	// Only the language is passed on: a shell rendered without the visitor's cookies or identity headers cannot
	// contain anything about them, whatever the page does.
	const response = await render(new Request(new URL(route.path, url), {
		headers: { Accept: "text/html", Cookie: `${LOCALE_COOKIE}=${locale}` },
	}));
	if (response.status !== 200 || !response.headers.get("Content-Type")?.startsWith("text/html") || response.headers.has("Content-Encoding")) {
		await response.body?.cancel();
		return render(request);
	}
	const headers = [...response.headers].filter(([name]) => name !== "set-cookie" && name !== "content-length");
	const html = await response.text();
	ctx.waitUntil(env.BUCKET.put(key, serializeAppShell({ version, headers, html }), { httpMetadata: { contentType: "text/plain; charset=utf-8" } })
		.catch((error) => console.warn("App shell could not be stored", error)));
	return new Response(fillAppShell(html, route.ids), { headers });
}

async function readShell(env: CloudflareEnv, key: string) {
	try {
		const object = await env.BUCKET.get(key);
		return object ? parseAppShell(await object.text()) : null;
	} catch (error) {
		console.warn("App shell could not be read", error);
		return null;
	}
}

/** The home page sends signed-in visitors to their first app; deciding that here skips rendering a page nobody sees. */
async function redirectSignedIn(request: Request, env: CloudflareEnv): Promise<Response | null> {
	const token = getSessionTokenFromRequest(request);
	const user = token ? await getUserFromSession(env, token).catch(() => null) : null;
	if (!user || user.disabled) return null;
	const headers = new Headers(getSecurityHeaders().map(({ key, value }): [string, string] => [key, value]));
	headers.set("Location", await getLandingPath(env, user));
	headers.set("Cache-Control", "no-store, must-revalidate");
	return new Response(null, { status: 307, headers });
}
