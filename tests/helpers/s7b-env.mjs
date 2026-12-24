/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/s7b-env.mjs
 *	@Date: 2026-12-23T20:00:00-08:00 (1798084800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T20:00:00-08:00 (1798084800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What the rows of slice S7b (CLDMV/digby#13) have in common: an engine with its own misses over a resolver stand-in
 * whose calls wait until the row lets them go, a fake clock with its timers, snapshots the row may swap, and a reply as a client
 * reads it. Nothing here imports the engine's own code except `createEngine`, loaded when an engine is made.
 */

import { createClock } from "./clock.mjs";
import { wire } from "./codec.mjs";
import { bytesOf, classifyBy, edns } from "./engine-env.mjs";
import { seeded } from "./reply-fixtures.mjs";
import { ent, hosted as listed, indexOf, part, recA, record } from "./s3-zones.mjs";
import { createTransport } from "./transport.mjs";

export { bytesOf, classifyBy, edns, wire };

/** The nodes, with an empty non-terminal for every name between one of them and the apex, as a compiled zone has them. */
function filled(apex, nodes) {
	const all = { ...nodes };
	const below = apex === "." ? (name) => name !== "" : (name) => name.endsWith(`.${apex}`);
	for (const name of Object.keys(nodes)) {
		for (let above = name.slice(name.indexOf(".") + 1); below(above); above = above.slice(above.indexOf(".") + 1)) {
			if (!Object.hasOwn(all, above)) all[above] = ent();
		}
	}
	return all;
}

/**
 * `hosted` of the zone fixtures, with those empty non-terminals in every variant and stripped copy. The rows of this slice build
 * every hosted zone with it.
 */
export function hosted(name, nodes = {}, { variants = {}, stripped = null, ...more } = {}) {
	const views = Object.entries(variants).map(([view, v]) => [view, { nodes: filled(name, { ...nodes, ...v.nodes }) }]);
	const copies = typeof stripped === "object" && stripped !== null ? Object.fromEntries(Object.entries(stripped).map(([view, v]) => [view, { nodes: filled(name, v.nodes) }])) : stripped;
	return listed(name, filled(name, nodes), { ...more, variants: Object.fromEntries(views), stripped: copies });
}

/** A client on the LAN, one outside it, and one outside it in the same view as the LAN client. */
export const LANC = Object.freeze({ view: "lan", recursion: true, internal: false, isLan: true });
export const OUT = Object.freeze({ view: "guest", recursion: true, internal: false, isLan: false });
export const OUT_SAME = Object.freeze({ view: "lan", recursion: true, internal: false, isLan: false });

/** Where each of them asks from. */
export const lan = (last = 50) => ({ address: `10.0.10.${last}`, port: 40000 });
export const out = (last = 50) => ({ address: `10.0.11.${last}`, port: 40000 });

/** Clients of `10.0.11.x` are outside (the view `guest`); every other is on the LAN. */
export const sides = (other = OUT, version = 1) => Object.freeze({ version, classify: (address) => (address.startsWith("10.0.11.") ? other : LANC) });

export const OPEN = Object.freeze({ rrl: { rate: 0 } });
export const tick = () => new Promise((resolve) => setImmediate(resolve));
export const settle = async () => {
	for (let i = 0; i < 4; i++) await tick();
};

/** A SOA of any owner, the root included (`recSoa` builds its names from the owner). */
export const soaOf = (owner, ttl = 300, minimum = 300) => record(owner, 6, { mname: "ns1.example.com.", rname: "host.example.com.", serial: 1, refresh: 7200, retry: 900, expire: 1209600, minimum }, ttl);

const TYPE_NAMES = { 1: "A", 5: "CNAME", 6: "SOA", 28: "AAAA", 43: "DS", 46: "RRSIG", 47: "NSEC" };

/** A record as `name ttl TYPE value`; a SOA has no value. */
export function text(r) {
	const d = r.data;
	let value = "";
	if (r.type === 1 || r.type === 28) value = d.address;
	else if (r.type === 5) value = d.target;
	else if (r.type === 46) value = TYPE_NAMES[d.typeCovered] ?? String(d.typeCovered);
	else if (r.type === 47) value = d.next;
	else if (r.type === 43) value = String(d.keyTag);
	return `${r.name} ${r.ttl} ${TYPE_NAMES[r.type] ?? r.type}${value === "" ? "" : ` ${value}`}`;
}

/** What a client reads in a reply. `error` is the list of extended error codes. */
export function shown(bytes) {
	const r = wire.decode(bytes);
	return {
		rcode: r.rcode,
		ad: r.flags.ad,
		answers: r.answers.map(text),
		authorities: r.authorities.map(text),
		error: (r.edns?.options ?? []).filter((o) => o.code === 15).map((o) => o.infoCode)
	};
}

/** The values alone: `10.0.10.7`, `host.new.example.com.`. */
export const values = (reply) => reply.answers.map((line) => line.split(" ").at(-1));

/** A reply as one line: the rcode, the extended errors and the values. */
export const short = (reply) => `${reply.rcode} [${reply.error.join(",")}] ${values(reply).join(" ")}`.trim();

/** A rejection of the resolver, as section 3.3 has it. */
export const reject = (code = "unreachable") => Object.assign(new Error(code), { code });

/** The answer a row gives for a name it says nothing about. */
export const plain = (question) => part({ answers: [recA(question.name, "203.0.113.7")] });

/** A resolver's answer for a CNAME: the chain ends at the target when `stop` says it is ours, else it goes on to an address. */
export function follow(options, name, target, address = "203.0.113.7", ttl = 300) {
	const cname = record(name, 5, { target }, ttl);
	return options.stop(target) ? part({ answers: [cname], next: target }) : part({ answers: [cname, recA(target, address, ttl)] });
}

/**
 * An engine over the real misses and cache.
 * @param {object} [args]
 * @param {object[]} [args.zones]
 * @param {object} [args.index] - instead of `zones`
 * @param {object|null} [args.views]
 * @param {object} [args.policy]
 * @param {(question: object, options: object, call: number, begun: unknown) => object} [args.answers] - what a released call answers; it may throw
 * @param {(question: object, options: object) => unknown} [args.begin] - what a resolver does as soon as it is called
 * @param {boolean} [args.resolver] - false: `resolve` is null
 * @param {"udp"|"tcp"} [args.transport]
 * @param {(point: string) => void} [args.hook] - called from inside `now`, `snapshots` and `encode`
 * @param {object} [args.misses]
 * @param {Function} [args.create] - another `createEngine` than the one under `src`
 * @returns {Promise<object>}
 */
export async function env({ zones = [], index, views = sides(), policy = OPEN, answers = plain, begin = null, resolver = true, transport = "udp", hook = null, misses, create = null } = {}) {
	const createEngine = create ?? (await import("../../src/lib/engine/engine.mjs")).createEngine;
	const snap = { views, zones: index ?? indexOf(zones) };
	const clock = createClock();
	const random = seeded(7);
	const calls = [];
	let open = [];
	const resolve = (question, options) =>
		new Promise((done, fail) => {
			const call = { question, options, done, fail, n: calls.length + 1, begun: null };
			call.begun = begin === null ? null : begin(question, options);
			calls.push(call);
			open.push(call);
		});
	let surface = wire;
	let engineClock = clock;
	let snapshots = () => snap;
	if (hook !== null) {
		surface = new Proxy(wire, {
			get(target, property) {
				if (property !== "encode") return Reflect.get(target, property);
				return (...args) => {
					hook("encode");
					return target.encode(...args);
				};
			}
		});
		engineClock = {
			wall: clock.wall,
			now: () => {
				hook("now");
				return clock.now();
			}
		};
		snapshots = () => {
			hook("snapshots");
			return snap;
		};
	}
	const engine = createEngine({
		wire: surface,
		snapshots,
		clock: engineClock,
		timers: clock.timers,
		random: (n) => Uint8Array.from({ length: n }, () => Math.floor(random() * 256)),
		policy,
		misses,
		resolve: resolver ? resolve : null
	});
	const channel = createTransport(engine)[transport]({ listener: "lan" });
	let id = 0;

	/** Let the calls that match go, each with what `give` answers or throws. */
	async function release(match = () => true, give = answers) {
		const now = open.filter(match);
		open = open.filter((call) => !now.includes(call));
		for (const call of now) {
			try {
				call.done(give(call.question, call.options, call.n, call.begun));
			} catch (error) {
				call.fail(error);
			}
		}
		await settle();
		return now.length;
	}

	const api = {
		engine,
		clock,
		snap,
		calls,
		channel,
		/** Hand over a query; nothing is awaited. */
		ask(over = {}, source = lan()) {
			channel.raw(bytesOf({ id: ++id, edns: edns(), ...over }), source);
		},
		release,
		fail: (code = "unreachable", match = () => true) =>
			release(match, () => {
				throw reject(code);
			}),
		/** Release until no call waits. */
		async pump(give = answers) {
			for (let i = 0; i < 60 && open.length > 0; i++) await release(() => true, give);
			await settle();
		},
		/** Ask, let every call answer, and give the reply that was sent. */
		async answer(over, source) {
			const before = channel.sent.length;
			api.ask(over, source);
			await api.pump();
			return channel.sent.length > before ? shown(channel.sent[channel.sent.length - 1].bytes) : null;
		},
		/** Every reply so far. */
		replies: () => channel.sent.map((sent) => shown(sent.bytes)),
		last: () => (channel.sent.length === 0 ? null : shown(channel.sent[channel.sent.length - 1].bytes)),
		push(zonesNow) {
			snap.zones = zonesNow;
		},
		views(viewsNow) {
			snap.views = viewsNow;
		},
		/** The names asked, with the zone of the route: `host.example.com.@example.com.`. */
		asked: () => calls.map((call) => `${call.question.name}${call.options.route ? `@${call.options.route.zone}` : ""}`),
		counters: () => engine.status().counters
	};
	return api;
}

/** Ask, let every call end with what `give` answers or throws, and give the reply in one line. */
export async function once(api, over, source = lan(), give = undefined) {
	const before = api.channel.sent.length;
	api.ask(over, source);
	await api.pump(give);
	return api.channel.sent.length > before ? short(api.last()) : null;
}

/** The same question `times` times: each different reply once, so one text means that all were the same. */
export async function asks(api, over, source = lan(), give = undefined, times = 3) {
	const seen = [];
	for (let i = 0; i < times; i++) seen.push(await once(api, over, source, give));
	const different = [...new Set(seen)];
	return different.length === 1 ? different[0] : different;
}

/** A resolver that fails every call. */
export const down = () => {
	throw reject("unreachable");
};
