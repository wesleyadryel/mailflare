/** Mail folders with a list page and a `/<folder>/<messageId>` page. */
const MAIL_FOLDERS = ["inbox", "starred", "snoozed", "sent", "scheduled", "drafts", "archived", "promotions", "spam", "trash"];

/**
 * Pages whose server HTML is the same for everyone: they sit behind the client-side `AuthGuard`, so the server
 * only ever renders the splash screen. `:id` stands for one path segment. A page that reads the request on the
 * server (cookies, the signed-in user, the database) must not be listed; `tests/app-shell.test.mjs` checks that.
 */
export const APP_SHELL_ROUTES = [
	...MAIL_FOLDERS.flatMap((folder) => [`/${folder}`, `/${folder}/:id`]),
	"/folders/:id",
	"/folders/:id/:id",
	"/labels/:id",
	"/labels/:id/:id",
	"/launch",
	"/contacts",
	"/calendar",
	"/drive",
	"/admin",
	"/accounts",
	"/mailboxes",
	"/domains",
	"/licenses",
];

/** The ids the app creates: a nanoid (`newId`) or a hash (`inboundMessageId`), so few lengths are ever stored. */
const ID_SEGMENT = /^(?:msg_)?(?:[A-Za-z0-9_-]{21}|[0-9a-f]{64})$/;
const ROUTES = APP_SHELL_ROUTES.map((route) => route.slice(1).split("/"));

/**
 * Stands in for the nth id while a shell is rendered, so one stored shell serves every message. It is as long as
 * the id: the React payload inside the HTML prefixes some strings with their length, which must stay true.
 */
const placeholder = (index: number, length: number) => `mfshellid${index}`.padEnd(length, "x");

export interface AppShellRoute {
	/** The path to render, with placeholders instead of ids. */
	path: string;
	ids: string[];
}

export function matchAppShellRoute(pathname: string): AppShellRoute | null {
	const segments = pathname.slice(1).split("/");
	for (const route of ROUTES) {
		if (route.length !== segments.length) continue;
		if (!route.every((part, index) => (part === ":id" ? ID_SEGMENT.test(segments[index]) : part === segments[index]))) continue;
		const ids: string[] = [];
		const path = route.map((part, index) => (part === ":id" ? placeholder(ids.push(segments[index]) - 1, segments[index].length) : part));
		return { path: `/${path.join("/")}`, ids };
	}
	return null;
}

export function fillAppShell(html: string, ids: string[]): string {
	return ids.reduce((filled, id, index) => filled.replaceAll(placeholder(index, id.length), id), html);
}

/** A full page load, as opposed to a client navigation (RSC payload), a fetch or a prefetch of one. */
export function isDocumentRequest(request: Request): boolean {
	return request.method === "GET" && !request.headers.has("RSC") && (request.headers.get("Accept") ?? "").includes("text/html");
}

export function readCookie(request: Request, name: string): string | undefined {
	for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
		const separator = part.indexOf("=");
		if (separator !== -1 && part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
	}
	return undefined;
}

export interface StoredAppShell {
	/** Build and branding the HTML was rendered with; any other value makes the shell stale. */
	version: string;
	headers: [string, string][];
	html: string;
}

/** One JSON line with the version and headers, then the HTML verbatim, so reading it never parses the page. */
export function serializeAppShell({ html, ...head }: StoredAppShell): string {
	return `${JSON.stringify(head)}\n${html}`;
}

export function parseAppShell(stored: string): StoredAppShell | null {
	const end = stored.indexOf("\n");
	if (end === -1) return null;
	try {
		const head = JSON.parse(stored.slice(0, end)) as Omit<StoredAppShell, "html">;
		return typeof head.version === "string" && Array.isArray(head.headers) ? { ...head, html: stored.slice(end + 1) } : null;
	} catch {
		return null;
	}
}
