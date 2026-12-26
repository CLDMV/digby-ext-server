/**
 * @fileoverview The mark `extend: false` through the whole app (CLDMV/digby#165), with the real resolver: an answer that was given the
 * late way, and one for which a check was switched off. Each is answered, then the network is cut, and once its TTL is over it is
 * SERVFAIL, not the old address. The resolver's signed tree stands in for the network, so no packet leaves.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { composeTestHost } from "@cldmv/rummage/testing";
import { UUID } from "@cldmv/rummage/uuid";
import { HINTS } from "../node_modules/@cldmv/digby-ext-resolver/src/lib/hints.mjs";
import { ADMIN, DEFAULTS } from "../node_modules/@cldmv/digby-ext-resolver/tests/helpers/composed.mjs";
import { tree } from "../node_modules/@cldmv/digby-ext-resolver/tests/helpers/resolving.mjs";
import { createTree } from "../node_modules/@cldmv/digby-ext-resolver/tests/helpers/tree.mjs";
import { wire } from "./helpers/codec.mjs";
import { container } from "./helpers/snapshots.mjs";
import { lan, shown, sides } from "./helpers/s7b-env.mjs";
import { createTransport } from "./helpers/transport.mjs";

vi.mock("../node_modules/@cldmv/digby-ext-resolver/src/lib/anchors.mjs", async (original) => {
	const real = await original();
	const { createSigner } = await import("../node_modules/@cldmv/digby-ext-resolver/tests/helpers/sign.mjs");
	return { ...real, builtIn: () => [createSigner({ zone: ".", algorithm: 8, clock: { wall: () => Math.floor(Date.now() / 1000) }, id: "." }).ds(2)] };
});

const JOB = "digby-ext-resolver.turn";
const NAME = "www.example.com.";
const ADDRESS = "203.0.113.80";
const LISTEN = "10.0.10.250";
const DAY = 86_400_000;

/** Timers that never fire, so no time check is ever made. */
const still = { setTimeout: () => ({ unref() {} }), clearTimeout() {} };

/** The clocks as they are, whatever a row makes of them. */
const date = Date.now.bind(Date);
const steady = performance.now.bind(performance);

let t;
let id = 0;
afterEach(async () => {
	vi.restoreAllMocks();
	await t?.close();
	t = undefined;
}, 60_000);

/** The machine's clock is `wrong` milliseconds ahead, and `passed` milliseconds have gone by. */
function clocks({ wrong = 0, passed = 0 }) {
	vi.spyOn(Date, "now").mockImplementation(() => date() + wrong + passed);
	vi.spyOn(performance, "now").mockImplementation(() => steady() + passed);
}

/**
 * The tree, its root at the built-in root's addresses too. It is signed at the true time: a clock that is ahead is the machine's, and
 * signatures that ended before the resolver's `FLOOR` would be refused the late way too.
 */
function network() {
	const texts = tree();
	texts["."] = { ...texts["."], at: [texts["."].at, ...HINTS.flatMap((hint) => hint.addresses)].flat() };
	const timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (timer) => clearTimeout(timer) };
	const { exchange } = createTree(texts, { clock: { now: steady, wall: () => Math.floor(date() / 1000), timers } });
	const addresses = [...new Set(Object.values(texts).flatMap((each) => each.at))];
	return {
		exchange,
		cut: () => {
			for (const address of addresses) exchange.refuse(address);
		}
	};
}

/** The app with the server, the resolver and the store. Nothing is sent before `wired`. */
async function composed() {
	t = await composeTestHost({
		ext: new URL("..", import.meta.url),
		packages: ["@cldmv/digby-ext-resolver", "@cldmv/rummage-ext-store", "@cldmv/rummage-ext-store-driver-sqlite"],
		app: "digby",
		store: "sqlite",
		actions: { observe: true, transactions: true, effects: true },
		surfaces: { "@cldmv/rummage": { "time.configure": ["@cldmv/digby-ext-resolver"] } },
		clock: { timers: still, known: [...DEFAULTS, "www.example.com"] }
	});
	await t.api.server.snapshot.set("views", sides(undefined, 1));
	await t.api.server.snapshot.zones.set(container({ zones: [], version: 2 }));
	await t.actions.idle();
}

/** The way to send, the listeners, and two turns of the job: one that may be under way, and one that sees every mark. */
async function wired(exchange) {
	await t.run(async () => (await import("../node_modules/@cldmv/digby-ext-resolver/src/lib/live.mjs")).use(exchange));
	await (await import("../src/lib/upstream.mjs")).peek().listeners([{ address: LISTEN, port: 53 }]);
	await t.actions.idle();
	await t.scheduler.run(JOB);
	await t.scheduler.run(JOB);
}

/** One query of a client at home, through the server's own engine. */
async function ask() {
	const channel = createTransport((await import("../src/lib/running.mjs")).running()).udp();
	const flags = { qr: false, opcode: 0, rd: true };
	const edns = { udpSize: 1232, version: 0, dnssecOk: false, z: 0, options: [] };
	await channel.raw(wire.encode({ id: ++id, flags, rcode: 0, questions: [{ name: NAME, type: 1, class: 1 }], edns }), lan());
	return channel.sent.length === 0 ? null : shown(channel.sent[0].bytes);
}

/** The good answer's TTL, once there is one: the resolver fetches the root's keys by itself after its start. */
async function answered() {
	const reply = await vi.waitFor(
		async () => {
			const got = await ask();
			expect(got?.rcode).toBe(0);
			return got;
		},
		{ timeout: 30_000, interval: 1000 }
	);
	expect([reply.ad, reply.answers.length]).toEqual([false, 1]);
	const [, ttl, ...rest] = reply.answers[0].split(" ");
	expect(rest).toEqual(["A", ADDRESS]);
	return Number(ttl);
}

const failed = async () => {
	const reply = await ask();
	expect([reply?.rcode, reply?.answers]).toEqual([2, []]);
};

describe("an answer that must not outlive its TTL, with the real resolver", () => {
	it("a listed name with the clock 20 days ahead is answered, and 61 seconds after the network is cut it is SERVFAIL", async () => {
		const wrong = 20 * DAY;
		await composed();
		clocks({ wrong });
		const { exchange, cut } = network();
		await t.actions.act("resolver.time.set", [{ servers: ["www.example.com"] }], ADMIN);
		await wired(exchange);
		expect(await answered()).toBeLessThanOrEqual(60);
		expect((await t.actions.act("resolver.status", [], ADMIN)).clock.rescued.map((each) => each.name)).toContain(NAME);
		cut();
		clocks({ wrong, passed: 61_000 });
		await failed();
	}, 300_000);

	it("a name whose check is off is answered, and once its TTL is over and the network is cut it is SERVFAIL", async () => {
		await composed();
		const { exchange, cut } = network();
		const fields = { name: "example.com.", kind: "unchecked", until: Math.floor(date() / 1000) + 3600 };
		await t.as(ADMIN).invoke("records.apply", { recordType: "resolver-trust", op: "create", id: UUID.TB().toString(), fields });
		await wired(exchange);
		const ttl = await answered();
		expect((await t.actions.act("resolver.status", [], ADMIN)).trust.map((each) => each.name)).toEqual(["example.com."]);
		cut();
		clocks({ passed: (ttl + 1) * 1000 });
		await failed();
	}, 300_000);
});
