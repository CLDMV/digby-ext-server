/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/pending-80.test.vitest.mjs
 *	@Date: 2026-12-23T18:56:51-08:00 (1798081011)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T18:56:51-08:00 (1798081011)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview CLDMV/digby#80: queries waiting, calls started and lookups are counted per network for an outside IPv6 client (its
 * /56), per address for an IPv4 client and for every internal client. `miss.mjs` takes the key as the option `network`;
 * `clientKey` of address.mjs is what `engine.mjs` is to pass. No sleeps: the clock stand-in and held calls end every wait.
 */

import { describe, expect, it } from "vitest";
import { clientKey, network as networkOf, parseAddress } from "../../src/lib/engine/address.mjs";
import { cacheKey, createCache } from "../../src/lib/engine/cache.mjs";
import { createMiss } from "../../src/lib/engine/miss.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { createClock } from "../helpers/clock.mjs";
import { wire } from "../helpers/codec.mjs";
import { CLASS, TYPE, a, seeded, zeroStats } from "../helpers/reply-fixtures.mjs";
import { createResolver } from "../helpers/resolver.mjs";

const NO_DNSSEC = { wanted: false, unchecked: false };

/** The text `engine.mjs` gives a client: one address, one text. */
function textOf(octets) {
	if (octets.length === 4) return octets.join(".");
	const groups = [];
	for (let i = 0; i < 16; i += 2) groups.push(((octets[i] << 8) | octets[i + 1]).toString(16));
	return groups.join(":");
}

/** A client as `engine.mjs` hands it to `fetch`: the canonical text of the parsed address. */
function clientOf(address, internal = false) {
	const octets = parseAddress(address);
	return { view: "lan", isLan: false, internal, address: octets === null ? address : textOf(octets) };
}

/** The n-th address of site `site` (one /56): `sub` picks the /64 inside it. */
const v6 = (site, sub = 0, host = 1) => `2001:db8:0:${((site << 8) | sub).toString(16)}::${host.toString(16)}`;
const v4 = (n) => `10.0.10.${n}`;

function good(name, address = "10.0.10.7") {
	return { rcode: 0, answers: [a(name, address, 60)], authorities: [], authenticated: false, next: null };
}

/** Everything a miss needs; `network` is `clientKey` unless `plain` leaves the option out. */
function make({ pending, plain = false, network = clientKey } = {}) {
	const stats = zeroStats();
	const clock = createClock();
	const policy = readPolicy(pending === undefined ? undefined : { pending });
	const cache = createCache({ clock, policy, reply: createReply({ wire, stats }), format: wire.record.format, stats });
	const resolver = createResolver();
	const options = { stats, clock, timers: clock.timers, policy, cache, resolve: resolver.resolve };
	if (!plain) options.network = network;
	const miss = createMiss(options);
	const held = new Map();
	const env = { round: 0 };
	/** Hold the calls for a name until `finish`; every name gets an answer. */
	function hold(name) {
		resolver.answer(name, TYPE.A, good(name));
		if (!held.has(name)) held.set(name, resolver.hold(name));
		return held.get(name);
	}
	/** The name of this round: a new one after every `finish`, so an answer kept in the cache is never met again. */
	const name = () => `r${env.round}.example.net.`;
	return Object.assign(env, { stats, clock, resolver, miss, policy, hold, held, name });
}

/** One query's way into `fetch`, as the engine makes it. */
function ask(env, { name = env.name(), address = v6(1), internal = false, client = null, isolated = false, within = null } = {}) {
	env.hold(name);
	return env.miss.fetch({
		key: cacheKey({ view: "lan", lan: false, route: undefined, dnssec: false, unchecked: false, type: TYPE.A, name }),
		question: { name, type: TYPE.A, class: CLASS.IN },
		route: null,
		client: client ?? clientOf(address, internal),
		deadline: env.clock.now() + (within ?? env.policy.pending.deadline),
		stop: () => false,
		address: () => null,
		dnssec: NO_DNSSEC,
		strict: 0,
		zones: {},
		isolated
	});
}

async function settled() {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** End every held call with its answer. */
async function finish(env) {
	for (const [name, held] of [...env.held]) {
		held.release();
		env.held.delete(name);
	}
	env.round++;
	await settled();
}

const ZERO = { calls: 0, open: 0, isolated: 0, lookups: 0, waiting: 0, addresses: 0, starters: 0, refresh: { calls: 0, starters: 0 } };

/** `count` queries for one name from the addresses `address(i)` gives; the promises. */
function crowd(env, count, address, over = {}) {
	return Array.from({ length: count }, (_, i) => ask(env, { address: address(i), ...over }));
}

describe("digby#80 a network counts as one for an outside IPv6 client", () => {
	it("80.1 101 addresses of one /56 outside the LAN: 100 wait and the 101st is refused", async () => {
		const env = make();
		const first = crowd(env, 100, (i) => v6(1, i % 256, i + 1));
		expect(env.miss.size().waiting).toBe(100);
		const last = await ask(env, { address: v6(1, 200, 9999) });
		expect(last).toMatchObject({ status: "failed", reason: "limit" });
		expect(env.stats.pending.refused).toBe(1);
		expect(env.miss.size().waiting).toBe(100);
		await finish(env);
		expect((await Promise.all(first)).every((result) => result.status === "ok")).toBe(true);
	});

	it("80.2 two /56 side by side each have their own 100", async () => {
		const env = make();
		crowd(env, 100, (i) => v6(1, i, 1));
		crowd(env, 100, (i) => v6(2, i, 1));
		expect(env.miss.size().waiting).toBe(200);
		expect(env.stats.pending.refused).toBe(0);
		expect(await ask(env, { address: v6(1, 250) })).toMatchObject({ reason: "limit" });
		expect(await ask(env, { address: v6(2, 250) })).toMatchObject({ reason: "limit" });
		expect(env.stats.pending.refused).toBe(2);
		await finish(env);
	});

	it("80.3 the first and the last /64 of a /56 count together, the next /56 does not", async () => {
		const env = make({ pending: { client: 2 } });
		ask(env, { address: v6(1, 0) });
		ask(env, { address: v6(1, 255, 0xffff) });
		expect(await ask(env, { address: v6(1, 17) })).toMatchObject({ reason: "limit" });
		const next = ask(env, { address: v6(2, 0) });
		expect(env.miss.size().waiting).toBe(3);
		expect(env.stats.pending.refused).toBe(1);
		await finish(env);
		expect((await next).status).toBe("ok");
	});

	it("80.4 a client of one /56 does not take from another client of the same host number in a different /56", async () => {
		const env = make({ pending: { client: 1 } });
		ask(env, { address: v6(1, 0, 5) });
		ask(env, { address: v6(2, 0, 5) });
		expect(env.miss.size().waiting).toBe(2);
		expect(env.stats.pending.refused).toBe(0);
		await finish(env);
	});
});

describe("digby#80 clientKey", () => {
	it("80.25 it groups outside addresses exactly as `network` groups them, and leaves every other one alone", () => {
		const rand = seeded(80);
		const hex = (limit) => Math.floor(rand() * limit).toString(16);
		const byKey = new Map();
		const byNetwork = new Map();
		const drawn = new Set();
		for (let i = 0; i < 4000; i++) {
			// the first two groups differ one at a time, so a key that leaves either out joins two networks
			const front = ["2001:db8", "3fff:db8", "3fff:1"][Math.floor(rand() * 3)];
			const octets = parseAddress(`${front}:${hex(3)}:${hex(1024)}::${hex(65536)}`);
			const address = textOf(octets);
			const key = clientKey({ internal: false, address });
			const net = networkOf(octets);
			expect(byKey.get(key) ?? net).toBe(net);
			expect(byNetwork.get(net) ?? key).toBe(key);
			byKey.set(key, net);
			byNetwork.set(net, key);
			drawn.add(address);
			expect(clientKey({ internal: true, address })).toBe(address);
		}
		expect(drawn.size).toBeGreaterThan(3900);
		expect(byKey.size).toBeGreaterThan(10);
		for (const address of ["10.0.10.7", "", "2001:db8::zz"]) expect(clientKey({ internal: false, address })).toBe(address);
	});

	it("80.26 every way to write an address gives one key", () => {
		const keyOf = (text) => clientKey(clientOf(text));
		for (const text of ["2001:db8:0:1ff::1", "2001:DB8:0:1FF::1", "2001:0db8:0000:01ff:0000:0000:0000:0001", "2001:db8:0:1ff::1%eth0", "2001:db8:0:100::"]) expect(keyOf(text)).toBe("2001:db8:0:1/56");
		expect(keyOf("2001:db8:0:200::")).toBe("2001:db8:0:2/56");
		expect(keyOf("2001:db8:0:ff00::1")).toBe("2001:db8:0:255/56");
		expect(keyOf("::")).toBe("0:0:0:0/56");
		for (const text of ["10.0.10.7", "::ffff:10.0.10.7", "::FFFF:a00:a07"]) expect(keyOf(text)).toBe("10.0.10.7");
		expect(clientKey(clientOf("2001:DB8::1%eth0", true))).toBe("2001:db8:0:0:0:0:0:1");
	});
});

describe("digby#80 what stays per address", () => {
	it("80.5 IPv4 neighbours are not counted together: 101 addresses of one /24 all wait, one address stops at its 101st", async () => {
		const env = make();
		crowd(env, 101, (i) => v4(i + 1));
		expect(env.miss.size().waiting).toBe(101);
		expect(env.stats.pending.refused).toBe(0);
		crowd(env, 99, () => v4(1));
		expect(env.stats.pending.refused).toBe(0);
		expect(await ask(env, { address: v4(1) })).toMatchObject({ status: "failed", reason: "limit" });
		expect(env.miss.size().waiting).toBe(101 + 99);
		await finish(env);
	});

	it("80.6 internal IPv6 clients of one /56 each have their own limit", async () => {
		const env = make({ pending: { client: 2, internal: 3 } });
		crowd(env, 50, (i) => v6(1, i, 1), { internal: true });
		expect(env.miss.size().waiting).toBe(50);
		expect(env.stats.pending.refused).toBe(0);
		// one internal address stops at pending.internal, not at pending.client and not at the /56
		crowd(env, 2, () => v6(1, 0, 1), { internal: true });
		expect(await ask(env, { address: v6(1, 0, 1), internal: true })).toMatchObject({ reason: "limit" });
		expect(env.miss.size().waiting).toBe(52);
		await finish(env);
	});

	it("80.7 an internal client and an outside client of the same /56 are counted apart", async () => {
		const env = make({ pending: { client: 1, internal: 1 } });
		ask(env, { address: v6(1, 0, 1), internal: true });
		ask(env, { address: v6(1, 0, 2) });
		expect(env.miss.size().waiting).toBe(2);
		expect(env.stats.pending.refused).toBe(0);
		await finish(env);
	});

	it("80.8 the mapped address ::ffff:10.0.10.7 counts as the IPv4 address 10.0.10.7, and mapped neighbours stay apart", async () => {
		const env = make({ pending: { client: 3 } });
		ask(env, { address: "::ffff:10.0.10.7" });
		ask(env, { address: "10.0.10.7" });
		ask(env, { address: "::ffff:10.0.10.7" });
		expect(await ask(env, { address: "10.0.10.7" })).toMatchObject({ reason: "limit" });
		expect(await ask(env, { address: "::ffff:10.0.10.7" })).toMatchObject({ reason: "limit" });
		crowd(env, 10, (i) => `::ffff:10.0.10.${i + 20}`);
		expect(env.miss.size().waiting).toBe(13);
		await finish(env);
	});

	it("80.9 an address that can't be parsed, and an empty one, count as before: by their own text", async () => {
		const env = make({ pending: { client: 2 } });
		for (const text of ["not-an-address", "", "2001:db8::zz"]) {
			ask(env, { address: text });
			ask(env, { address: text });
			expect(await ask(env, { address: text })).toMatchObject({ reason: "limit" });
		}
		expect(env.miss.size().waiting).toBe(6);
		expect(env.stats.fault).toBe(0);
		await finish(env);
	});
});

describe("digby#80 every count is given back under the key it was taken with", () => {
	async function fillAndRefuse(env, address) {
		const results = crowd(env, 100, address);
		expect(await ask(env, { address: address(100) })).toMatchObject({ reason: "limit" });
		return results;
	}
	const inSite = (site) => (i) => v6(site, i % 256, i + 1);

	it("80.10 after an answer: counts at zero, and the /56 takes 100 again", async () => {
		const env = make();
		await fillAndRefuse(env, inSite(1));
		await finish(env);
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.stats.pending.now).toBe(0);
		await fillAndRefuse(env, inSite(1));
		await finish(env);
	});

	it("80.11 after a failure of the resolver", async () => {
		const env = make();
		await fillAndRefuse(env, inSite(1));
		env.held.get(env.name()).fail("timeout");
		env.held.clear();
		env.round++;
		await settled();
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.stats.pending.now).toBe(0);
		await fillAndRefuse(env, inSite(1));
		await finish(env);
	});

	it("80.12 after the deadline", async () => {
		const env = make();
		await fillAndRefuse(env, inSite(1));
		env.clock.advance(env.policy.pending.deadline);
		await settled();
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.stats.pending.now).toBe(0);
		expect(env.clock.pending()).toBe(0);
		env.held.clear();
		env.round++;
		await fillAndRefuse(env, inSite(1));
		await finish(env);
	});

	it("80.13 after close", async () => {
		const env = make();
		const results = await fillAndRefuse(env, inSite(1));
		env.miss.close();
		expect((await Promise.all(results)).every((result) => result.reason === "closed")).toBe(true);
		expect(env.miss.size()).toEqual(ZERO);
		expect(env.stats.pending.now).toBe(0);
		expect(env.clock.pending()).toBe(0);
	});

	it("80.14 the class of a client changes while it waits: outside to internal, the /56 count still goes down", async () => {
		const env = make();
		const clients = Array.from({ length: 100 }, (_, i) => clientOf(v6(1, i, i + 1)));
		const results = clients.map((client) => ask(env, { client }));
		expect(await ask(env, { address: v6(1, 200) })).toMatchObject({ reason: "limit" });
		for (const client of clients) client.internal = true;
		await finish(env);
		await Promise.all(results);
		expect(env.miss.size()).toEqual(ZERO);
		await fillAndRefuse(env, inSite(1));
		await finish(env);
	});

	it("80.15 the class changes the other way: internal to outside, the address count still goes down", async () => {
		const env = make({ pending: { client: 100, internal: 2 } });
		const client = clientOf(v6(1, 0, 1), true);
		const first = ask(env, { client });
		const second = ask(env, { client });
		expect(await ask(env, { address: v6(1, 0, 1), internal: true })).toMatchObject({ reason: "limit" });
		client.internal = false;
		await finish(env);
		await Promise.all([first, second]);
		expect(env.miss.size()).toEqual(ZERO);
		ask(env, { address: v6(1, 0, 1), internal: true });
		ask(env, { address: v6(1, 0, 1), internal: true });
		expect(await ask(env, { address: v6(1, 0, 1), internal: true })).toMatchObject({ reason: "limit" });
		await finish(env);
	});

	it("80.16 a query that joins a call of a client of another class: each count goes back under its own key", async () => {
		const env = make({ pending: { client: 1, internal: 1 } });
		const starter = ask(env, { address: v6(1, 0, 1), internal: true });
		const joiner = ask(env, { address: v6(1, 0, 2) });
		expect(env.miss.size()).toMatchObject({ calls: 1, open: 1, waiting: 2, addresses: 2, starters: 1 });
		await finish(env);
		await Promise.all([starter, joiner]);
		expect(env.miss.size()).toEqual(ZERO);
		ask(env, { address: v6(1, 0, 1), internal: true });
		ask(env, { address: v6(1, 0, 2) });
		expect(env.stats.pending.refused).toBe(0);
		await finish(env);
	});
});

describe("digby#80 calls and lookups started from one /56", () => {
	it("80.17 100 calls started from one outside /56 are one starter, the 101st new call is refused, and every count goes back", async () => {
		const env = make();
		const names = Array.from({ length: 101 }, (_, i) => `n${i}.example.net.`);
		const results = names.slice(0, 100).map((name, i) => ask(env, { name, address: v6(1, i, 1) }));
		expect(env.miss.size()).toMatchObject({ calls: 100, open: 100, waiting: 100, addresses: 1, starters: 1 });
		expect(await ask(env, { name: names[100], address: v6(1, 150, 1) })).toMatchObject({ status: "failed", reason: "limit" });
		expect(env.resolver.calls).toHaveLength(100);
		await finish(env);
		await Promise.all(results);
		expect(env.miss.size()).toEqual(ZERO);
	});

	it("80.18 calls that outlive their waiters still count for the /56 until they end", async () => {
		const env = make({ pending: { client: 2 } });
		const one = ask(env, { name: "a.example.net.", address: v6(1, 0, 1), within: 100 });
		const two = ask(env, { name: "b.example.net.", address: v6(1, 1, 1), within: 100 });
		env.clock.advance(100);
		await Promise.all([one, two]);
		expect(env.miss.size()).toMatchObject({ waiting: 0, addresses: 0, open: 2, starters: 1 });
		expect(await ask(env, { name: "c.example.net.", address: v6(1, 9, 1) })).toMatchObject({ status: "failed", reason: "limit" });
		ask(env, { name: "c.example.net.", address: v6(2, 9, 1) });
		expect(env.miss.size()).toMatchObject({ open: 3, starters: 2, waiting: 1 });
		await finish(env);
		expect(env.miss.size()).toEqual(ZERO);
	});

	it("80.19 lookups from one /56 count with the isolated calls only: 20, the 21st is busy, and no address or starter is taken", async () => {
		const env = make();
		for (let i = 0; i < 20; i++) ask(env, { name: `iso${i}.example.net.`, address: v6(1, i, 1), isolated: true });
		expect(env.miss.size()).toMatchObject({ isolated: 20, lookups: 20, addresses: 0, starters: 0, waiting: 0 });
		expect(await ask(env, { name: "extra.example.net.", address: v6(1, 99, 1), isolated: true })).toEqual({ status: "busy" });
		await finish(env);
		expect(env.miss.size()).toEqual(ZERO);
	});

	it("80.20 lookups joined to a call of a client of that /56 count as lookups, and the client keeps its one place", async () => {
		const env = make();
		const client = ask(env, { address: v6(1, 0, 1) });
		const joined = Array.from({ length: 19 }, (_, i) => ask(env, { address: v6(1, i, 2), isolated: true }));
		ask(env, { name: "alone.example.net.", address: v6(1, 40, 1), isolated: true });
		expect(env.miss.size()).toMatchObject({ lookups: 20, waiting: 1, addresses: 1, starters: 1 });
		expect(await ask(env, { name: "extra.example.net.", isolated: true })).toEqual({ status: "busy" });
		await finish(env);
		await Promise.all([client, ...joined]);
		expect(env.miss.size()).toEqual(ZERO);
	});
});

describe("digby#80 the option `network`", () => {
	it("80.21 it is called once for each query that counts, with its client, and not for a lookup", async () => {
		const seen = [];
		const env = make({ network: (client) => (seen.push(client), client.address) });
		const client = clientOf(v4(1));
		ask(env, { client });
		ask(env, { client });
		ask(env, { address: v4(2), isolated: true });
		expect(seen).toEqual([client, client]);
		env.miss.close();
		expect(await ask(env, { client })).toMatchObject({ reason: "closed" });
		expect(seen).toHaveLength(2);
	});

	it("80.22 without it, the key is the address: the same /56 counts per address", async () => {
		const env = make({ plain: true, pending: { client: 1 } });
		ask(env, { address: v6(1, 0, 1) });
		ask(env, { address: v6(1, 0, 2) });
		expect(env.stats.pending.refused).toBe(0);
		expect(await ask(env, { address: v6(1, 0, 1) })).toMatchObject({ reason: "limit" });
		ask(env, { client: { view: "lan", isLan: false, internal: false } });
		expect(await ask(env, { client: { view: "lan", isLan: false, internal: false, address: "" } })).toMatchObject({ reason: "limit" });
		await finish(env);
	});

	it("80.23 a key that throws, or is not a string, counts as the address and is one fault", async () => {
		for (const bad of [() => { throw new Error("no key"); }, () => null, () => undefined, () => 7, () => ({})]) {
			const env = make({ network: bad, pending: { client: 2 } });
			ask(env, { address: v6(1, 0, 1) });
			ask(env, { address: v6(1, 0, 1) });
			expect(await ask(env, { address: v6(1, 0, 1) })).toMatchObject({ reason: "limit" });
			ask(env, { address: v6(1, 0, 2) });
			// the other address is a key of its own, so it waits: a bad key is not one shared key
			expect(env.miss.size().waiting).toBe(3);
			expect(env.stats.pending.refused).toBe(1);
			expect(env.stats.fault).toBe(4);
			await finish(env);
			expect(env.miss.size()).toEqual(ZERO);
		}
	});
});

describe("digby#80 a run against a plain reference", () => {
	/** One generated client with the key a reference gives it, written without the code under test. */
	function sketch(rand) {
		const site = 1 + Math.floor(rand() * 2);
		const sub = Math.floor(rand() * 4);
		const host = 1 + Math.floor(rand() * 2);
		const n = 1 + Math.floor(rand() * 5);
		const kind = rand();
		// the class belongs to the address, as it does in a network: v6 host 2 and v4 neighbours 4 and 5 are inside
		if (kind < 0.5) return { address: v6(site, sub, host), internal: host === 2, own: `v6:${site}:${sub}:${host}`, net: `net:${site}` };
		if (kind < 0.75) return { address: v4(n), internal: n >= 4, own: `v4:${n}`, net: `v4:${n}` };
		return { address: `::ffff:10.0.10.${n}`, internal: n >= 4, own: `v4:${n}`, net: `v4:${n}` };
	}

	/** One seed: how many times the counts differ from the reference. */
	async function run(seed, network, cases) {
		const rand = seeded(seed);
		const caps = { client: 5, internal: 4 };
		const env = make({ network, pending: caps });
		const gen = [0, 0, 0, 0, 0, 0];
		const waiting = new Map();
		const open = new Map();
		const calls = new Map();
		let waiters = [];
		let wrong = 0;
		let refused = 0;
		for (let step = 0; step < 300; step++) {
			if (rand() < 0.12 && calls.size > 0) {
				const names = [...calls.keys()];
				const name = names[Math.floor(rand() * names.length)];
				const call = calls.get(name);
				env.held.get(name).release();
				env.held.delete(name);
				await settled();
				calls.delete(name);
				gen[call.slot]++;
				open.set(call.starter, open.get(call.starter) - 1);
				for (const waiter of waiters.filter((w) => w.name === name)) waiting.set(waiter.ref, waiting.get(waiter.ref) - 1);
				waiters = waiters.filter((w) => w.name !== name);
			} else {
				const who = sketch(rand);
				const slot = Math.floor(rand() * 6);
				const name = `n${slot}g${gen[slot]}.example.net.`;
				const cap = who.internal ? caps.internal : caps.client;
				const ref = who.internal ? `own:${who.own}` : who.net;
				const running = calls.has(name);
				const over = (waiting.get(ref) ?? 0) >= cap || (!running && (open.get(ref) ?? 0) >= cap);
				cases.add(`${ref}|${who.address}|${slot}|${running}|${over}`);
				const before = env.miss.size().waiting;
				ask(env, { name, address: who.address, internal: who.internal });
				if ((env.miss.size().waiting - before === 1) === over) wrong++;
				if (over) refused++;
				else {
					waiting.set(ref, (waiting.get(ref) ?? 0) + 1);
					waiters.push({ name, ref });
					if (!running) {
						calls.set(name, { starter: ref, slot });
						open.set(ref, (open.get(ref) ?? 0) + 1);
					}
				}
			}
			if (env.miss.size().open !== [...open.values()].reduce((x, y) => x + y, 0)) wrong++;
		}
		env.miss.close();
		await settled();
		if (env.miss.size().waiting !== 0 || env.stats.pending.now !== 0) wrong++;
		return { wrong, refused };
	}

	it("80.24 40 seeds: the waiting and open counts match the reference at every step, and 3 faults are found", async () => {
		const cases = new Set();
		let refused = 0;
		let wrong = 0;
		for (let seed = 1; seed <= 40; seed++) {
			const out = await run(seed, clientKey, cases);
			wrong += out.wrong;
			refused += out.refused;
		}
		const faults = {
			"per address": (client) => client.address,
			"/48": (client) => (client.internal || !client.address.includes(":") ? client.address : client.address.split(":").slice(0, 3).join(":")),
			"internal by network": (client) => clientKey({ ...client, internal: false })
		};
		const found = {};
		for (const [name, network] of Object.entries(faults)) {
			found[name] = 0;
			for (let seed = 1; seed <= 40; seed++) if ((await run(seed, network, new Set())).wrong > 0) found[name]++;
		}
		console.log(`80.R random: 40 seeds, 12000 steps, ${cases.size} different cases, ${refused} refused; faults found: ${Object.entries(found).map(([n, c]) => `${n} ${c} of 40`).join(", ")}`);
		expect(wrong).toBe(0);
		expect(refused).toBeGreaterThan(100);
		expect(cases.size).toBeGreaterThan(300);
		for (const count of Object.values(found)) expect(count).toBeGreaterThan(0);
	});
});
