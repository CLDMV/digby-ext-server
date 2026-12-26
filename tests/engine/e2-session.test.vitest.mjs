/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/e2-session.test.vitest.mjs
 *	@Date: 2026-12-25T16:33:22-08:00 (1798245202)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T16:33:22-08:00 (1798245202)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The session over TLS (CLDMV/digby#115, slice E2): `createSession` is told its transport and hands it to
 * `engine.open`. What a transport does is slice E1's; these rows hold that a session over `tls` gets it.
 */

import { describe, expect, it } from "vitest";
import { createSession } from "../../src/lib/engine/session.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { keepalive, optionsOf, padding } from "../helpers/e1-env.mjs";
import { bytesOf, edns, from, makeEnv, TO, wire } from "../helpers/engine-env.mjs";
import { big, bigZones, framed, held, joined, peer, sessionEnv, settle, slow, until, withPrefix } from "../helpers/session-env.mjs";
import { many } from "./s8-session-random-rows.mjs";

const OPEN = { rrl: { rate: 0 } };

/** The session with `over` added to what it is made with. */
const made = (over) => ({ createSession: (args) => createSession({ ...args, ...over }) });
const TLS = made({ transport: "tls" });
const at = (port) => ({ to: { ...TO, port } });

/** A query that asks for padding. */
const asking = (id, name = "www.example.com.") => bytesOf({ id, name, edns: edns({ options: [padding()] }) });

/** The messages written, without their length octets. */
const messages = (far) => wire.framer.create().push(Buffer.concat(far.written));

/** Send one query and give its reply's octets. */
async function one(s, query) {
	s.far.send(withPrefix(query));
	await until(() => s.far.count() === 1);
	return messages(s.far)[0];
}

const shape = (reply) => ({ multiple: reply.length % 468 === 0, options: optionsOf(wire.decode(reply), 12).length });

describe("E2 session: over TLS", () => {
	it("E2 padding: over tls a query that asks is answered padded to a multiple of 468", async () => {
		const s = await sessionEnv({ policy: OPEN, module: TLS });
		expect(shape(await one(s, asking(1)))).toEqual({ multiple: true, options: 1 });
	});

	it("E2 default: with no transport given the same query is not padded and is counted under tcp", async () => {
		const s = await sessionEnv({ policy: OPEN });
		const reply = shape(await one(s, asking(1)));
		expect({ reply, queries: s.counters().queries }).toEqual({ reply: { multiple: false, options: 0 }, queries: { udp: 0, tcp: 1 } });
	});

	it("E2 port: the port doesn't say the transport, tls on port 53 is padded and tcp on port 853 is not", async () => {
		const tls = await sessionEnv({ policy: OPEN, module: made({ transport: "tls", ...at(53) }) });
		const tcp = await sessionEnv({ policy: OPEN, module: made({ transport: "tcp", ...at(853) }) });
		expect({ tls: shape(await one(tls, asking(1))).options, tcp: shape(await one(tcp, asking(1))).options }).toEqual({ tls: 1, tcp: 0 });
	});

	it("E2 counters: queries and replies over tls are counted under tls, and tcp stays where it was", async () => {
		const s = await sessionEnv({ policy: OPEN, module: TLS });
		s.far.send(joined([framed({ id: 1 }), framed({ id: 2 })]));
		await until(() => s.far.count() === 2);
		const { queries, replies } = s.counters();
		expect({ queries, replies }).toEqual({ queries: { udp: 0, tcp: 0, tls: 2 }, replies: { udp: 0, tcp: 0, tls: 2 } });
	});

	it("E2 keepalive: asked over tls, the option names tcp.idle", async () => {
		const seen = {};
		for (const idle of [10_000, 20_000]) {
			const s = await sessionEnv({ policy: { ...OPEN, tcp: { idle } }, module: TLS });
			const reply = await one(s, bytesOf({ id: 1, edns: edns({ options: [keepalive] }) }));
			seen[idle] = optionsOf(wire.decode(reply), 11).map((option) => option.timeout);
		}
		expect(seen).toEqual({ 10000: [100], 20000: [200] });
	});

	it("E2 big: a 60,000-octet answer to a client that isn't reading arrives whole and padded, in one write", async () => {
		const s = await sessionEnv({ policy: OPEN, module: TLS, zones: bigZones(), peer: { hold: true } });
		s.far.send(withPrefix(asking(1, "big.example.com.")));
		await until(() => s.far.state.writes === 1);
		await settle();
		const held_ = s.far.held();
		s.far.release();
		const reply = messages(s.far)[0];
		const decoded = wire.decode(reply);
		expect({ held: held_, writes: s.far.state.writes, tc: decoded.flags.tc, answers: decoded.answers.length, ...shape(reply) }).toEqual({ held: 1, writes: 1, tc: false, answers: 3750, multiple: true, options: 1 });
	});

	it("E2 pipeline: 200 queries with the resolver held, 64 reach the engine; of a slow and a fast one the fast one is answered first", async () => {
		const first = held();
		const full = await sessionEnv({ policy: OPEN, module: TLS, misses: first.misses });
		full.far.send(joined(Array.from({ length: 200 }, (_, i) => withPrefix(slow(i + 1)))));
		await until(() => first.calls.length >= 64);
		await settle();
		// a turn starts 64 too: the next turn comes first, so that only the pipeline holds the rest back
		full.clock.advance(0);
		await settle();
		const reached = { calls: first.calls.length, queries: full.counters().queries.tls };
		full.session.close();
		first.releaseAll();

		const second = held();
		const pair = await sessionEnv({ policy: OPEN, module: TLS, misses: second.misses });
		pair.far.send(joined([framed({ id: 1, name: "slow.example.net." }), framed({ id: 2 })]));
		await until(() => pair.far.count() === 1);
		const early = pair.far.ids();
		second.releaseAll();
		await until(() => pair.far.count() === 2);
		expect({ reached, early, all: pair.far.ids() }).toEqual({ reached: { calls: 64, queries: 64 }, early: [2], all: [2, 1] });
	});

	it("E2 idle and close: a message that began and stops is gone after tcp.idle; close() with queries waiting leaves no timer and no stream", async () => {
		const started = await sessionEnv({ policy: OPEN, module: TLS });
		started.far.send([0x00, 0x20, 0x12]);
		await settle();
		started.clock.advance(9999);
		await settle();
		const early = started.far.state.destroyed;
		started.clock.advance(1);
		await until(() => started.far.state.destroyed);

		const calls = held();
		const s = await sessionEnv({ policy: OPEN, module: TLS, misses: calls.misses });
		s.far.send(joined(Array.from({ length: 100 }, (_, i) => withPrefix(slow(i + 1)))));
		await until(() => calls.calls.length === 64);
		s.session.close();
		const { list, timers, stream } = s.session.size();
		calls.releaseAll();
		await settle();
		expect({ early, list, timers, stream, destroyed: s.far.state.destroyed, writes: s.far.state.writes }).toEqual({ early: false, list: 0, timers: 0, stream: false, destroyed: true, writes: 0 });
	});

	it("E2 random: 100 of S8's seeded worlds over tls keep to the model, with as many queries and sessions as over tcp", { timeout: 600_000 }, async () => {
		const transports = new Set();
		const overTls = {
			createSession: (args) =>
				createSession({
					...args,
					transport: "tls",
					engine: {
						open: (opened) => {
							transports.add(opened.transport);
							return args.engine.open(opened);
						}
					}
				})
		};
		const tcp = await many(100, 5000, { createSession });
		const tls = await many(100, 5000, overTls);
		console.log(`E2 random: ${tls.different} different worlds over tls, ${tls.sessions} sessions, ${tls.queries} queries`);
		expect({ found: tls.found, transports: [...transports], different: tls.different, sessions: tls.sessions, queries: tls.queries }).toEqual({
			found: [],
			transports: ["tls"],
			different: 100,
			sessions: tcp.sessions,
			queries: tcp.queries
		});
	});

	it("E2 refused: a transport the engine doesn't know throws its error, and the stream is left alone", async () => {
		const env = await makeEnv({ policy: OPEN });
		const listeners = (stream) => ["readable", "end", "drain", "close", "error"].map((name) => stream.listenerCount(name)).join(" ");
		const thrown = (call) => {
			try {
				call();
				return "nothing";
			} catch (error) {
				return `${error.code} ${error.field} ${error.message}`;
			}
		};
		const seen = {};
		for (const [label, transport] of Object.entries({ "another name": "dot", "capitals": "TLS", "null": null, "a list": ["tls"] })) {
			const far = peer();
			const before = listeners(far.stream);
			const wanted = thrown(() => env.engine.open({ listener: "lan", transport, send: () => true }));
			const got = thrown(() =>
				createSession({ stream: far.stream, from: from(50), to: TO, listener: "lan", engine: env.engine, wire, policy: () => readPolicy(OPEN), timers: env.clock.timers, clock: env.clock, transport })
			);
			seen[label] = {
				theEnginesError: got === wanted && wanted !== "nothing",
				listeners: listeners(far.stream) === before,
				destroyed: far.state.destroyed,
				writes: far.state.writes
			};
		}
		const left = { theEnginesError: true, listeners: true, destroyed: false, writes: 0 };
		expect(seen).toEqual({ "another name": left, "capitals": left, "null": left, "a list": left });
	});
});
