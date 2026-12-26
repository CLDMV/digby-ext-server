/**
 * @fileoverview Checking switched on again through the whole app (CLDMV/digby#166): the composed server and resolver, a signed zone
 * whose signatures are wrong, the resolver's policy, and a resolver that is started anew. The tree stands in for the network, so no packet leaves.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { composeTestHost } from "@cldmv/rummage/testing";
import { UUID } from "@cldmv/rummage/uuid";
import { ADMIN, DEFAULTS, OWN_SERVERS } from "../node_modules/@cldmv/digby-ext-resolver/tests/helpers/composed.mjs";
import { tree } from "../node_modules/@cldmv/digby-ext-resolver/tests/helpers/resolving.mjs";
import { createTree } from "../node_modules/@cldmv/digby-ext-resolver/tests/helpers/tree.mjs";
import { delegate, type, wrong } from "../node_modules/@cldmv/digby-ext-resolver/tests/helpers/trusting.mjs";
import { HINTS } from "../node_modules/@cldmv/digby-ext-resolver/src/lib/hints.mjs";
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
const LISTEN = "10.0.10.250";
const BROKEN = "203.0.113.20";
const still = { setTimeout: () => ({ unref() {} }), clearTimeout() {} };

/** The tree with `broken.com.`, every signature wrong but those over its keys, the root at the built-in root's addresses too. */
function network() {
	const com = [
		delegate("example.com.", "ns1.example.com.", "203.0.113.5"),
		delegate("broken.com.", "ns1.broken.com.", BROKEN)
	].join("\n");
	const broken = (records) => records.flatMap((each) => (each.type === type.RRSIG && each.data.typeCovered !== type.DNSKEY ? wrong(each, 1) : [each]));
	const texts = tree({
		"com.": { at: "198.51.100.2", zone: com, sign: { algorithm: 13 } },
		"broken.com.": { at: BROKEN, zone: "www A 203.0.113.101", sign: { algorithm: 13, after: broken } }
	});
	texts["."] = { ...texts["."], at: [texts["."].at, ...HINTS.flatMap((hint) => hint.addresses)].flat() };
	const clock = { now: () => performance.now(), wall: () => Math.floor(Date.now() / 1000), timers: { set: (fn, ms) => setTimeout(fn, ms), clear: (timer) => clearTimeout(timer) } };
	return createTree(texts, { clock }).exchange;
}

let t;
let engine;
let exchange;
let id = 0;

/** A query of a client at home: the reply in one line. */
async function ask(name, { dnssecOk = false } = {}) {
	const channel = createTransport(engine).udp();
	const flags = { qr: false, opcode: 0, rd: true };
	const edns = { udpSize: 1232, version: 0, dnssecOk, z: 0, options: [] };
	await channel.raw(wire.encode({ id: ++id, flags, rcode: 0, questions: [{ name, type: 1, class: 1 }], edns }), lan());
	await vi.waitFor(() => expect(channel.sent).toHaveLength(1), { timeout: 10_000 });
	return shown(channel.sent[0].bytes);
}

/** Give the resolver its way to send. */
const wired = () => t.run(async () => (await import("../node_modules/@cldmv/digby-ext-resolver/src/lib/live.mjs")).use(exchange));

/** The resolver's policy saved as these fields, and the turns of its job that see it. */
let policy;
async function save(fields) {
	const create = policy === undefined;
	policy ??= UUID.TB().toString();
	await t.as(ADMIN).invoke("records.apply", { recordType: "resolver-policy", op: create ? "create" : "update", id: policy, fields });
	await t.actions.idle();
	await t.scheduler.run(JOB);
	await t.scheduler.run(JOB);
}

describe("checking switched on again, through the server", () => {
	beforeAll(async () => {
		t = await composeTestHost({
			ext: new URL("..", import.meta.url),
			packages: ["@cldmv/digby-ext-resolver", "@cldmv/rummage-ext-store", "@cldmv/rummage-ext-store-driver-sqlite"],
			app: "digby",
			store: "sqlite",
			actions: { observe: true, transactions: true, effects: true },
			surfaces: { "@cldmv/rummage": { "time.configure": ["@cldmv/digby-ext-resolver"] } },
			clock: { timers: still, known: [...DEFAULTS, ...OWN_SERVERS] }
		});
		const upstream = (await import("../src/lib/upstream.mjs")).peek();
		engine = (await import("../src/lib/running.mjs")).running();
		await t.api.server.snapshot.set("views", sides(undefined, 1));
		await t.api.server.snapshot.zones.set(container({ zones: [], version: 2 }));
		exchange = network();
		await wired();
		await upstream.listeners([{ address: LISTEN, port: 53 }]);
		await t.actions.idle();
		await t.scheduler.run(JOB);
		await t.scheduler.run(JOB);
		// the resolver fetches the root's keys by itself after its start
		await vi.waitFor(async () => expect((await ask("www.example.com.")).rcode).toBe(0), { timeout: 30_000, interval: 1000 });
		// a failure is kept far longer than the row waits, so only the server being told ends it
		await t.as(ADMIN).invoke("records.apply", { recordType: "server-policy", op: "create", id: UUID.TB().toString(), fields: { cache: { failure: 300 } } });
		await t.actions.idle();
		await t.scheduler.run("digby-ext-server.policy.changed");
	}, 300_000);
	afterAll(() => t?.close());

	it.each(["off", "permissive"])(
		"serves nothing that it kept while validation was %s",
		async (validation) => {
			// a failure of the row before is kept, and nothing says anything when checking is switched off
			engine.cache.flush();
			await save({ validation });
			await vi.waitFor(async () => expect((await ask("www.broken.com.")).rcode).toBe(0), { timeout: 10_000, interval: 200 });
			// kept now: the answer lives far longer than the row waits, so only the server being told ends it
			expect((await ask("www.broken.com.")).answers.join(" ")).toContain("203.0.113.101");
			await save({ validation: "on" });
			await vi.waitFor(async () => expect((await ask("www.broken.com.")).rcode).toBe(2), { timeout: 10_000, interval: 200 });
			expect((await ask("www.broken.com.")).answers).toEqual([]);
			expect((await ask("www.example.com.")).rcode).toBe(0);
		},
		120_000
	);

	it("keeps what it has through a restart of the resolver, and still hears of a change after it", async () => {
		expect((await ask("www.example.com.")).rcode).toBe(0);
		const forgot = vi.spyOn(engine, "forget");
		try {
			expect(await t.setEnabled("digby.resolver", false)).toMatchObject({ ok: true });
			await t.scheduler.run("digby-ext-server.policy.changed");
			expect(await t.setEnabled("digby.resolver", true)).toMatchObject({ ok: true });
			await wired();
			await t.scheduler.run("digby-ext-server.policy.changed");
			await vi.waitFor(() => expect(forgot).toHaveBeenCalledWith(null, false), { timeout: 10_000, interval: 50 });
			await t.scheduler.run(JOB);
			// the first word of the new resolver comes before that of any change
			await save({ validation: "permissive" });
			await save({ validation: "on" });
			await vi.waitFor(() => expect(forgot).toHaveBeenCalledWith([], true), { timeout: 10_000, interval: 50 });
			expect(forgot.mock.calls.filter(([, all]) => all)).toHaveLength(1);
		} finally {
			forgot.mockRestore();
		}
	}, 120_000);
});
