import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after, beforeEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "app-shell-test-"));
const mocks = {
	"@/lib/apps/landing": "export async function getLandingPath(env, user) { return user.landing; }",
	"@/lib/auth/session": "export async function getUserFromSession(env, token) { return globalThis.appShellTest.users[token] ?? null; }",
	"@/lib/branding/service": "export async function getBranding() { return globalThis.appShellTest.branding; }",
	"@/lib/realtime/utils": "export function getSessionTokenFromRequest(request) { return /ep_session=([^;]+)/.exec(request.headers.get('Cookie') ?? '')?.[1]; }",
};
await build({
	stdin: {
		contents: "export * from './src/lib/app-shell/service.ts'; export * from './src/lib/app-shell/utils.ts';",
		resolveDir: root,
		sourcefile: "app-shell-test.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true, platform: "node", format: "esm", logLevel: "silent",
	plugins: [{ name: "app-shell-dependencies", setup(builder) {
		builder.onResolve({ filter: /^@\// }, ({ path }) => path in mocks ? { path, namespace: "mock" } : undefined);
		builder.onLoad({ filter: /.*/, namespace: "mock" }, ({ path }) => ({ contents: mocks[path], loader: "js" }));
	} }],
});
const { APP_SHELL_ROUTES, matchAppShellRoute, serveAppShell } = await import(pathToFileURL(join(directory, "entry.mjs")).href);
after(() => rmSync(directory, { recursive: true, force: true }));

const FOLDER = "V1StGXR8_Z5jdHi6B-myT";
const MESSAGE = "msg_4f90d13a42-Kx_zQ7bWcR";
const INBOUND = `msg_${"0a".repeat(32)}`;

let objects, renders, env, waiting;
const ctx = { waitUntil: (promise) => waiting.push(promise) };

beforeEach(() => {
	objects = new Map();
	renders = [];
	waiting = [];
	globalThis.appShellTest = { users: {}, branding: { appName: "Mailflare", hasCustomIcon: false, canCustomizeBranding: false } };
	env = { BUCKET: {
		get: async (key) => objects.has(key) ? { text: async () => objects.get(key) } : null,
		put: async (key, value) => { objects.set(key, value); },
	} };
});

// Echoes everything the page could have read, so anything personal that reaches a render shows up in the HTML.
async function render(request) {
	renders.push(request);
	const seen = [...request.headers].map(([name, value]) => `${name}=${value}`).join("|");
	return new Response(`<html>\n${new URL(request.url).pathname}\n${seen}</html>`, {
		headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'self'", "Cache-Control": "no-store", "Set-Cookie": "leak=1" },
	});
}

function page(path, headers = {}) {
	return new Request(`https://mail.example${path}`, { headers: { Accept: "text/html,*/*", ...headers } });
}

async function serve(request, { renderer = render, buildId = "build-1" } = {}) {
	const response = await serveAppShell(request, env, ctx, renderer, buildId);
	await Promise.all(waiting.splice(0));
	return response;
}

test("a page is rendered once and then served from storage with the same headers", async () => {
	const first = await serve(page("/inbox"));
	const second = await serve(page("/inbox"));
	assert.equal(renders.length, 1);
	assert.equal(await second.text(), await first.text());
	assert.equal(second.headers.get("Cache-Control"), "no-store");
	assert.equal(second.headers.get("Content-Security-Policy"), "default-src 'self'");
	assert.equal(second.headers.get("Set-Cookie"), null);
});

test("nothing about the visitor reaches the stored page", async () => {
	await serve(page(`/inbox/${MESSAGE}`, {
		Cookie: "ep_session=secret; mailflare-locale=pt-BR",
		"Cf-Access-Jwt-Assertion": "jwt-secret",
		"Cf-Access-Authenticated-User-Email": "person@example.com",
	}));
	const stored = [...objects].flat().join("\n");
	for (const secret of ["secret", "person@example.com", MESSAGE]) assert.ok(!stored.includes(secret), secret);
	assert.equal(renders[0].headers.get("Cookie"), "mailflare-locale=pt-BR");
});

test("one stored page serves every id of a route", async () => {
	const other = FOLDER.replace("V1", "W2");
	assert.ok((await (await serve(page(`/folders/${FOLDER}/${MESSAGE}`))).text()).includes(`\n/folders/${FOLDER}/${MESSAGE}\n`));
	assert.ok((await (await serve(page(`/folders/${other}/${MESSAGE}`))).text()).includes(`\n/folders/${other}/${MESSAGE}\n`));
	assert.equal(renders.length, 1);
});

test("length prefixes in the page stay true for every id", async () => {
	const renderer = async (request) => {
		const { pathname } = new URL(request.url);
		return new Response(`T${pathname.length.toString(16)},${pathname}`, { headers: { "Content-Type": "text/html" } });
	};
	for (const path of [`/inbox/${MESSAGE}`, `/inbox/${INBOUND}`, `/folders/${FOLDER}/${INBOUND}`]) {
		for (const attempt of ["rendered", "stored"]) {
			const html = await (await serve(page(path), { renderer })).text();
			assert.equal(html, `T${path.length.toString(16)},${path}`, attempt);
		}
	}
});

test("language, build and branding each get a fresh page", async () => {
	await serve(page("/inbox"));
	await serve(page("/inbox", { Cookie: "mailflare-locale=pt-BR" }));
	assert.equal(renders.length, 2);
	await serve(page("/inbox"), { buildId: "build-2" });
	assert.equal(renders.length, 3);
	globalThis.appShellTest.branding = { appName: "Acme", hasCustomIcon: true, canCustomizeBranding: true };
	await serve(page("/inbox"), { buildId: "build-2" });
	assert.equal(renders.length, 4);
	await serve(page("/inbox"), { buildId: "build-2" });
	assert.equal(renders.length, 4);
	assert.equal(objects.size, 2, "a new build replaces the old page instead of adding one");
});

test("other requests reach the app unchanged", async () => {
	const requests = [
		page("/inbox", { RSC: "1" }),
		page("/inbox?_rsc=abc"),
		page("/calendar?event=1"),
		page("/login"),
		page("/inbox/%3Cscript%3E"),
		page("/inbox/a/b"),
		page("/inbox/unknown-id-format"),
		new Request("https://mail.example/inbox", { headers: { Accept: "application/json" } }),
		new Request("https://mail.example/inbox", { method: "POST", headers: { Accept: "text/html" } }),
	];
	for (const request of requests) await serve(request);
	assert.equal(renders.length, requests.length);
	requests.forEach((request, index) => assert.equal(renders[index], request, request.url));
	const development = page("/inbox");
	await serve(development, { buildId: "" });
	assert.equal(renders.at(-1), development);
	assert.equal(objects.size, 0);
});

test("a failed render is not stored and the original request decides the answer", async () => {
	const request = page("/inbox");
	const response = await serve(request, { renderer: async (target) => new Response("x", { status: target === request ? 503 : 500 }) });
	assert.equal(response.status, 503);
	assert.equal(objects.size, 0);
});

test("storage failures and damaged objects fall back to rendering", async (t) => {
	t.mock.method(console, "warn", () => {});
	objects.set("app-shell/en/inbox", "not a shell");
	assert.equal((await serve(page("/inbox"))).status, 200);
	env.BUCKET.get = async () => { throw new Error("offline"); };
	env.BUCKET.put = async () => { throw new Error("offline"); };
	assert.equal((await serve(page("/inbox"))).status, 200);
	assert.equal(renders.length, 2);
});

test("the home page redirects only active signed-in users", async () => {
	globalThis.appShellTest.users = { good: { disabled: false, landing: "/launch" }, off: { disabled: true } };
	const response = await serve(page("/", { Cookie: "ep_session=good" }));
	assert.equal(response.status, 307);
	assert.equal(response.headers.get("Location"), "/launch");
	assert.ok(response.headers.get("Content-Security-Policy"));
	assert.equal(renders.length, 0);
	await serve(page("/", { Cookie: "ep_session=off" }));
	await serve(page("/", { Cookie: "ep_session=unknown" }));
	await serve(page("/"));
	assert.equal(renders.length, 3);
});

// An app's frame lives in its package; `src/pages.tsx` there maps the layout key to a component file.
function appLayoutSources(source) {
	return [...source.matchAll(/<AppLayout app="([\w-]+)" layout="([^"]+)"/g)].map(([, app, layout]) => {
		const src = join(root, "packages", `plugin-${app}`, "src");
		const pages = readFileSync(join(src, "pages.tsx"), "utf8");
		const entry = new RegExp(`^\\s*"?${layout.replace(/[[\]]/g, "\\$&")}"?(?:: (\\w+))?,`, "m").exec(pages);
		const file = entry && new RegExp(`import ${entry[1] ?? layout} from "([^"]+)"`).exec(pages)?.[1];
		assert.ok(file, `${app} has no ${layout}`);
		return readFileSync(join(src, `${file}.tsx`), "utf8");
	});
}

test("every listed route is a guarded page that reads nothing from the request on the server", () => {
	const app = join(root, "src", "app");
	const groups = [".", ...readdirSync(app).filter((name) => /^\(.+\)$/.test(name) && statSync(join(app, name)).isDirectory())];
	for (const route of APP_SHELL_ROUTES) {
		const found = groups.map((group) => {
			let folder = join(app, group);
			const chain = [folder];
			for (const part of route.slice(1).split("/")) {
				const next = existsSync(folder) && readdirSync(folder).find((name) => part === ":id" ? /^\[\w+\]$/.test(name) : name === part);
				if (!next) return null;
				chain.push(folder = join(folder, next));
			}
			return existsSync(join(folder, "page.tsx")) ? chain : null;
		}).find(Boolean);
		assert.ok(found, `${route} has no page`);
		const files = [...found.map((folder) => join(folder, "layout.tsx")), join(found.at(-1), "page.tsx")].filter((file) => existsSync(file));
		const sources = files.map((file) => readFileSync(file, "utf8")).flatMap((source) => [source, ...appLayoutSources(source)]);
		assert.ok(sources.some((source) => source.includes("<AuthGuard") && !source.includes('mode="public"')), `${route} is not behind AuthGuard`);
		for (const [index, source] of sources.entries()) {
			assert.doesNotMatch(source, /next\/headers|auth\/cookies|auth\/session|lib\/cloudflare"|from "@\/db/, `${route} source ${index}`);
		}
		assert.ok(matchAppShellRoute(route.replaceAll(":id", FOLDER)), route);
	}
});
