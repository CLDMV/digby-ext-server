/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/compose-upstream.test.vitest.mjs
 *	@Date: 2026-12-25T20:04:17-08:00 (1798257857)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:04:17-08:00 (1798257857)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The composed server with the real resolver (CLDMV/digby#16). The resolver sends to a stand-in over its signed tree,
 * with a forwarder, so no packet leaves. The tree's root key is put in place of the built-in ones, so that signed answers prove.
 * Every query goes through the engine the server made at its start, except where a row needs one of its own.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { composeTestHost } from "@cldmv/rummage/testing";
import { UUID } from "@cldmv/rummage/uuid";
import { ADMIN, DEFAULTS, FWD, OWN_SERVERS, PERSON, standIn } from "../node_modules/@cldmv/digby-ext-resolver/tests/helpers/composed.mjs";
import { wire } from "./helpers/codec.mjs";
import { container } from "./helpers/snapshots.mjs";
import { host, hosted, indexOf, routed } from "./helpers/s3-zones.mjs";
import { lan, out, shown, sides } from "./helpers/s7b-env.mjs";
import { createTransport } from "./helpers/transport.mjs";

vi.mock("../node_modules/@cldmv/digby-ext-resolver/src/lib/anchors.mjs", async (original) => {
	const real = await original();
	const { createSigner } = await import("../node_modules/@cldmv/digby-ext-resolver/tests/helpers/sign.mjs");
	return { ...real, builtIn: () => [createSigner({ zone: ".", algorithm: 8, clock: { wall: () => Math.floor(Date.now() / 1000) }, id: "." }).ds(2)] };
});

const JOB = "digby-ext-resolver.turn";
const RESOLVER = "digby.resolver";
/** The server's listener. Not the composed helpers' one, which is the tree's stub server too. */
const LISTEN = "10.0.10.250";
/** Servers at home, each behind a forward zone of its own. */
const ROUTER = "10.0.10.2";
const BOUNCE = "10.0.10.3";
const UNSIGNED = "10.0.10.4";
const [A, DS] = [1, 43];

const still = { setTimeout: () => ({ unref() {} }), clearTimeout() {} };

const HOME = () => [
	hosted("example.net.", { "www.example.net.": host("10.0.10.20") }),
	hosted("plain.com.", { "www.plain.com.": host("10.0.10.21") }, { hidden: true }),
	routed("lan.example.com.", "forward", { to: [ROUTER] }),
	routed("loop.example.org.", "forward", { to: [BOUNCE] })
];

let t;
let upstream;
let engine;
let tree;
let version = 0;
let nextId = 1;
/** How long the router says its answers are good for, seconds. */
const TTL = 60;
/** The names each of the servers at home was asked. */
const heard = { router: [], bounce: [] };
/** How many replies the engine sent for each packet that came back to it. */
const answered = [];

/** A query as a client sends it. */
const message = (name, type, { id = nextId++, dnssec = true } = {}) =>
	wire.encode({ id, flags: { qr: false, opcode: 0, rd: true }, rcode: 0, questions: [{ name, type, class: 1 }], edns: { udpSize: 1232, version: 0, dnssecOk: dnssec, z: 0, options: [] } });

/** Hand one query to the server's engine. The reply's octets, or null when none was sent. */
async function send(name, { type = A, from = lan(), id, on = engine } = {}) {
	const channel = createTransport(on).udp();
	await channel.raw(message(name, type, { id }), from);
	return channel.sent.length === 0 ? null : channel.sent[0].bytes;
}
const ask = async (name, options) => shown(await send(name, options));
const values = (reply) => reply.answers.map((line) => line.split(" ").at(-1));

/** A reply of a server at home: an A record for `address`, or none. */
function replyOf(query, address, { rcode = 0, answers = null } = {}) {
	const { name } = query.questions[0];
	return wire.encode({
		id: query.id,
		flags: { qr: true, aa: true, rd: query.flags.rd, ra: true },
		rcode,
		questions: query.questions,
		answers: answers ?? (address === null ? [] : [{ name, type: A, class: 1, ttl: TTL, data: { address } }]),
		edns: query.edns === null ? null : { udpSize: 1232, version: 0, dnssecOk: query.edns.dnssecOk, z: 0, options: [] }
	});
}

/** The stand-in, with the servers at home put into it. */
function network() {
	const exchange = standIn();
	const home = (bytes, address) => {
		const query = wire.decode(bytes);
		const { name, type } = query.questions[0];
		if (type === A && name.toLowerCase() === address[0]) return replyOf(query, address[1]);
		return null;
	};
	/** The resolver's own octets, handed to the server's engine. The replies it sent for them. */
	const hand = async (bytes, address) => {
		const channel = createTransport(engine).udp();
		await channel.raw(bytes, { address, port: 40001 });
		return channel.sent;
	};
	// a router that answers what it knows, and sends the rest back to Digby with an id of its own
	const router = async (bytes) => {
		const query = wire.decode(bytes);
		const { name } = query.questions[0];
		heard.router.push(name.toLowerCase());
		const known = home(bytes, ["printer.lan.example.com.", "10.0.10.31"]) ?? home(bytes, ["ttl.lan.example.com.", "10.0.10.32"]);
		if (known !== null) return known;
		const relayed = Uint8Array.from(bytes);
		relayed[0] ^= 0x55;
		relayed[1] ^= 0x55;
		const [reply] = await hand(relayed, ROUTER);
		if (reply === undefined) return null;
		const got = wire.decode(reply.bytes);
		return replyOf(query, null, { rcode: got.rcode, answers: got.answers });
	};
	// sends the very packet back
	const bounce = async (bytes) => {
		const name = wire.decode(bytes).questions[0].name.toLowerCase();
		heard.bounce.push(name);
		if (name === "x.loop.example.org.") answered.push((await hand(Uint8Array.from(bytes), BOUNCE)).length);
		return null;
	};
	const unsigned = (bytes) => home(bytes, ["mail.example.com.", "10.0.10.30"]) ?? replyOf(wire.decode(bytes), null);
	for (const [address, answer] of [
		[ROUTER, router],
		[BOUNCE, bounce],
		[UNSIGNED, unsigned]
	]) {
		exchange.udp.answer(address, answer);
		exchange.tcp.answer(address, answer);
	}
	return exchange;
}

/** Push both snapshots, as views and zones do. */
async function push(zones, lists = {}) {
	await t.api.server.snapshot.set("views", sides(undefined, ++version));
	await t.api.server.snapshot.zones.set(container({ zones, version: ++version, ...lists }));
}

/** Two turns of the resolver's job: one that may be under way, and one that sees every mark. */
async function turn() {
	await t.actions.idle();
	await t.scheduler.run(JOB);
	await t.scheduler.run(JOB);
}

/** Give the resolver its way to send. */
async function wired() {
	tree = network();
	await t.run(async () => (await import("../node_modules/@cldmv/digby-ext-resolver/src/lib/live.mjs")).use(tree));
}

describe("the server with the real resolver", () => {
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
		upstream = (await import("../src/lib/upstream.mjs")).peek();
		engine = (await import("../src/lib/running.mjs")).running();
		await push(HOME());
		// Said here by name: when this function throws, no row runs, C0 and C5b neither.
		const held = await t.run(async () => (await import("../node_modules/@cldmv/digby-ext-resolver/src/lib/live.mjs")).peek());
		if (held === null) throw new Error("C0: this file reaches another copy of the resolver's live.mjs than its leaves");
		await wired();
		// nothing but this file tells the listeners: X1 will
		await upstream?.listeners([{ address: LISTEN, port: 53 }]);
		await turn();
		if ((await t.api.resolver.status()).reason === "listeners") {
			const why = await upstream?.resolve({ name: "www.example.com.", type: A, class: 1 }, { lan: true, route: null }).catch((error) => error);
			throw new Error(`C5b: the listeners never reached the resolver from outside a call: ${why?.cause?.code} ${why?.cause?.message ?? why?.message}`);
		}
		await t.actions.act("resolver.forward.test", [{ to: [{ address: FWD }] }], ADMIN);
		await t.as(ADMIN).invoke("records.apply", {
			recordType: "resolver-policy",
			op: "create",
			id: UUID.TB().toString(),
			// also for clients outside: without the mark nothing of theirs would ever be sent, and P34 would show nothing
			fields: { mode: "forward", forward: { to: [{ address: FWD, outside: true }] }, validation: "on" }
		});
		await turn();
	}, 300_000);
	afterAll(() => t?.close());

	it("C0: the resolver's module the row reaches is the one the leaves use", async () => {
		const held = await t.run(async () => (await import("../node_modules/@cldmv/digby-ext-resolver/src/lib/live.mjs")).peek());
		expect(held).not.toBeNull();
		// the resolver fetches the root's keys by itself after its start, and is ready when they have come
		await vi.waitFor(async () => expect(await t.api.resolver.status()).toMatchObject({ mode: "forward", ready: true }), { timeout: 20_000 });
		expect((await t.api.server.status()).resolver).toBe(true);
	});

	// first of the rows that call: a plain call through `callers` from no call of anybody's, as a socket's callback will be
	it("C5b: resolve and own go through from a bare setImmediate", async () => {
		const [said, answer] = await new Promise((resolve, reject) =>
			setImmediate(() => {
				try {
					const own = upstream.own(new Uint8Array(12), { address: LISTEN });
					const options = { lan: true, route: null, deadline: performance.now() + 10_000, stop: () => false, address: () => null };
					upstream.resolve({ name: "www.example.com.", type: A, class: 1 }, options).then((got) => resolve([own, got]), reject);
				} catch (error) {
					reject(error);
				}
			})
		);
		expect(said).toBe(false);
		expect(answer.rcode).toBe(0);
	});

	it("C1: a client at home gets a public name from the tree, proven where it is signed", async () => {
		const reply = await ask("www.example.com.");
		expect([reply.rcode, reply.ad, values(reply).includes("203.0.113.80")]).toEqual([0, true, true]);
	});

	it("C5: the resolver sees the server as its caller, in a person's request too", async () => {
		const options = () => ({ lan: true, route: null, deadline: performance.now() + 10_000, stop: () => false, address: () => null });
		const answer = await t.as(PERSON).run(() => upstream.resolve({ name: "www.example.org.", type: A, class: 1 }, options()));
		expect(answer.rcode).toBeTypeOf("number");
		expect(await t.as(PERSON).run(() => upstream.own(new Uint8Array(12), { address: LISTEN }))).toBe(false);
	});

	it("C-own: a packet costs under 5 µs while nothing is out", () => {
		const packet = message("www.example.com.", A);
		const from = { address: "10.0.10.50" };
		upstream.own(packet, from);
		const times = 20_000;
		const at = performance.now();
		for (let i = 0; i < times; i++) upstream.own(packet, from);
		const mean = ((performance.now() - at) * 1000) / times;
		console.log(`OWN mean ${mean.toFixed(3)} µs over ${times}`);
		expect(mean).toBeLessThan(5);
	});

	it("C-clock: an engine whose clock starts elsewhere ends every question at once with 22", async () => {
		const { createEngine } = await import("../src/lib/engine/engine.mjs");
		const other = createEngine({
			wire,
			resolve: upstream.resolve,
			own: upstream.own,
			snapshots: () => ({ views: sides(), zones: indexOf(HOME()) }),
			clock: { now: () => performance.now() - 1_000_000, wall: () => Date.now() / 1000 },
			random: (n) => crypto.getRandomValues(new Uint8Array(n))
		});
		const first = await ask("www.example.org.", { on: other });
		const second = await ask("www.example.com.", { on: other });
		other.close();
		expect([first.rcode, first.error, second.rcode, second.error]).toEqual([2, [22], 2, [22]]);
	});

	it("P20: the resolver's own packet sent back is dropped, the client gets SERVFAIL, and it is asked again", async () => {
		const name = "x.loop.example.org.";
		const times = () => heard.bounce.filter((each) => each === name).length;
		expect((await ask(name)).rcode).toBe(2);
		const first = times();
		expect(first).toBeGreaterThan(0);
		expect((await ask(name)).rcode).toBe(2);
		expect(times()).toBeGreaterThan(first);
		// nothing was sent for a packet that was Digby's own
		expect([answered.length > 0, answered.filter((count) => count !== 0)]).toEqual([true, []]);
	});

	it("P20c: a router that sends back what it doesn't know is answered for what it knows, and costs one question for each else", async () => {
		expect(values(await ask("printer.lan.example.com."))).toEqual(["10.0.10.31"]);
		heard.router.length = 0;
		const names = Array.from({ length: 10 }, (_, i) => `n${i}.lan.example.com.`);
		const at = performance.now();
		// each from a network of its own: error replies are limited for each /24
		const replies = await Promise.all(names.map((name, i) => ask(name, { from: { address: `10.0.${20 + i}.1`, port: 40000 } })));
		expect(performance.now() - at).toBeLessThan(1000);
		expect(replies.map((reply) => reply.rcode)).toEqual(names.map(() => 2));
		// the relayed query is answered "back" by Digby, so it never comes to the router a second time
		expect(names.map((name) => heard.router.filter((each) => each === name).length)).toEqual(names.map(() => 1));
	});

	it("C10: DS with DO for a signed stub zone is the parent's, and proves", async () => {
		const { STUB } = await import("../node_modules/@cldmv/digby-ext-resolver/tests/helpers/owned.mjs");
		await push([...HOME(), routed("example.org.", "stub", { to: [STUB] })]);
		const reply = await ask("example.org.", { type: DS, from: lan(70) });
		expect([reply.rcode, reply.ad, reply.error, reply.answers.some((line) => line.includes(" DS "))]).toEqual([0, true, [], true]);
		await push(HOME());
	});

	it("C11: an unsigned copy at home of a signed public domain is answered, not proven", async () => {
		await push([...HOME(), routed("example.com.", "forward", { to: [UNSIGNED] })]);
		const reply = await ask("mail.example.com.", { from: lan(71) });
		expect([reply.rcode, reply.ad, values(reply)]).toEqual([0, false, ["10.0.10.30"]]);
		await push(HOME());
	});

	it("P34: outside, a private zone on, switched off or failed gives the same octets and is never asked about", async () => {
		const name = "www.plain.com.";
		const from = out(80);
		const before = tree.calls.length;
		// another name of a client outside is asked about, so that nothing asked below says something
		expect((await ask("out.example.com.", { from: out(83) })).rcode).toBe(3);
		const on = await send(name, { from, id: 7 });
		await push(HOME().filter((zone) => zone.zone !== "plain.com."), { disabled: [{ zone: "plain.com.", hidden: true }] });
		const off = await send(name, { from: out(81), id: 7 });
		await push(HOME().filter((zone) => zone.zone !== "plain.com."), { failed: [{ zone: "plain.com.", hidden: true }] });
		const failed = await send(name, { from: out(82), id: 7 });
		await push(HOME());
		expect(Buffer.from(off).toString("hex")).toBe(Buffer.from(on).toString("hex"));
		expect(Buffer.from(failed).toString("hex")).toBe(Buffer.from(on).toString("hex"));
		expect(shown(on).rcode).toBe(2);
		const names = tree.calls.slice(before).map((call) => wire.decode(call.data).questions[0].name.toLowerCase());
		expect(names).toContain("out.example.com.");
		expect(names.filter((each) => each === "plain.com." || each.endsWith(".plain.com."))).toEqual([]);
	});

	it("C4: with the resolver off, an answer that ran out in the memory is still given, with error 3", async () => {
		expect(values(await ask("ttl.lan.example.com.", { from: lan(90) }))).toEqual(["10.0.10.32"]);
		const real = performance.now.bind(performance);
		const spy = vi.spyOn(performance, "now");
		try {
			expect(await t.setEnabled(RESOLVER, false)).toMatchObject({ ok: true });
			spy.mockImplementation(() => real() + (TTL + 60) * 1000);
			const reply = await ask("ttl.lan.example.com.", { from: lan(91) });
			expect([reply.rcode, reply.error, values(reply)]).toEqual([0, [3], ["10.0.10.32"]]);
		} finally {
			spy.mockRestore();
			await t.setEnabled(RESOLVER, true);
			await wired();
			await turn();
		}
	}, 120_000);

	it("C3: switched off and on again, the zones at home answer all along, and the listeners are told again by the server alone", async () => {
		const hidden = async (last) => Buffer.from(await send("www.plain.com.", { from: out(last), id: 7 })).toString("hex");
		const running = await hidden(100);
		expect(await t.setEnabled(RESOLVER, false)).toMatchObject({ ok: true });
		expect(values(await ask("www.example.net.", { from: lan(100) }))).toEqual(["10.0.10.20"]);
		expect(await ask("a.example.org.", { from: lan(101) })).toMatchObject({ rcode: 2, error: [14] });
		// a private zone looks the same from outside without a resolver
		expect(await hidden(101)).toBe(running);
		expect((await t.api.server.status()).resolver).toBe(false);
		expect(await t.setEnabled(RESOLVER, true)).toMatchObject({ ok: true });
		await wired();
		await turn();
		expect(values(await ask("www.example.net.", { from: lan(102) }))).toEqual(["10.0.10.20"]);
		// the first question may find it without listeners; it brings them
		const first = await ask("www.example.org.", { from: lan(103) });
		if (first.rcode !== 0) expect(first.error).toEqual([14]);
		await turn();
		expect((await ask("www.example.org.", { from: lan(104) })).rcode).toBe(0);
	}, 120_000);

	it("C12: the server deactivated, the resolver has no listeners any more", async () => {
		expect(await t.deactivate("digby.server")).toMatchObject({ ok: true });
		await turn();
		expect(await t.api.resolver.status()).toMatchObject({ ready: false, reason: "listeners" });
		expect([(await import("../src/lib/upstream.mjs")).peek(), (await import("../src/lib/running.mjs")).running()]).toEqual([null, null]);
	}, 60_000);
});
