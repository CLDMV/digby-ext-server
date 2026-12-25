/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/e1-transport.test.vitest.mjs
 *	@Date: 2026-12-25T11:52:00-08:00 (1798228320)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T11:52:00-08:00 (1798228320)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The transport table of the engine (CLDMV/digby#115, slice E1): the facts of the four transports as replies show
 * them, what `open` takes, that no other file asks for a transport by name, and the counters.
 */

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TRANSPORTS as TABLE } from "../../src/lib/engine/transport.mjs";
import { bytesOf, classifyBy, cookie, edns, from, GUEST, makeEnv, noQuestion, withTsig, wire } from "../helpers/engine-env.mjs";
import { channelOf, index, keepalive, optionsOf, padding, TRANSPORTS } from "../helpers/e1-env.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";

const OPEN = { rrl: { rate: 0 } };
const env = (args = {}) => makeEnv({ index: index(), policy: OPEN, ...args });

/** One value for each transport. */
async function eachTransport(value) {
	const out = {};
	for (const transport of TRANSPORTS) out[transport] = await value(transport);
	return out;
}

/** The decoded reply to one query over a transport, from a new engine. */
async function asked(transport, over) {
	const channel = channelOf((await env()).engine, transport);
	return wire.decode(await channel.octets(bytesOf(over)));
}

/** How many of `count` equal questions from outside, all in the same instant, are answered. */
async function flood(transport, count) {
	const channel = channelOf((await env({ views: classifyBy({}, GUEST), policy: {} })).engine, transport);
	const data = bytesOf({ edns: edns() });
	for (let i = 0; i < count; i++) channel.raw(data);
	return channel.sent.length;
}

const answersKeepalive = async (transport) => optionsOf(await asked(transport, { edns: edns({ options: [keepalive] }) }), 11).length === 1;
const typesForAny = async (transport) => new Set((await asked(transport, { name: "multi.example.com.", type: 255, edns: edns() })).answers.map((r) => r.type)).size;

describe("E1 the transport table", () => {
	it("E1 facts: each of the five facts of the four transports, as replies show them", async () => {
		const seen = await eachTransport(async (transport) =>
			[
				(await flood(transport, 40)) < 40 && "limited",
				!(await asked(transport, { name: "big.example.com.", edns: edns() })).flags.tc && "whole",
				(await typesForAny(transport)) === 1 && "minimal",
				(await answersKeepalive(transport)) && "keepalive",
				optionsOf(await asked(transport, { edns: edns({ options: [padding()] }) }), 12).length === 1 && "padded"
			]
				.filter(Boolean)
				.join(" ")
		);
		expect(seen).toEqual({ udp: "limited minimal", tcp: "whole keepalive", tls: "whole keepalive padded", https: "whole padded" });
	});

	// `reply.pad` stops at 65,535 and takes no size limit, which is right only while every padded transport sends whole replies
	it("E1 table: a padded transport is a whole one", () => {
		const rows = Object.entries(TABLE);
		const names = (keep) => rows.filter(([, facts]) => keep(facts)).map(([name]) => name);
		expect({ padded: names((facts) => facts.padded).length >= 2, limitedSize: names((facts) => facts.padded && !facts.whole) }).toEqual({ padded: true, limitedSize: [] });
	});

	// session.mjs is left out because it names the transport it opens, which is no question about one (slice E2 hands it in)
	it("E1 sources: no file under src/lib/engine but transport.mjs and session.mjs holds a transport's name as a text", () => {
		const root = new URL("../../src/lib/engine/", import.meta.url);
		const named = (file) => [...readFileSync(new URL(file, root), "utf8").matchAll(/(["'`])(udp|tcp|tls|https)\1/g)].map((match) => `${file}: ${match[0]}`);
		const files = readdirSync(root, { recursive: true }).filter((file) => file.endsWith(".mjs"));
		const others = files.filter((file) => file !== "transport.mjs" && file !== "session.mjs");
		expect({ read: others.length > 15, found: others.flatMap(named), control: named("session.mjs").includes('session.mjs: "tcp"') }).toEqual({ read: true, found: [], control: true });
	});

	it("E1 open: other names, inherited ones and other types are refused, and the refusal names all four", async () => {
		const { engine } = await env();
		const bad = {
			"another name": "quic",
			"an empty text": "",
			"capitals": "UDP",
			"constructor": "constructor",
			"__proto__ as a name": "__proto__",
			"toString": "toString",
			"a list of udp": ["udp"],
			"an object that turns into tcp": { toString: () => "tcp" },
			"a boxed text": new String("tls"),
			"a number": 1,
			"null": null,
			"nothing": undefined
		};
		const seen = {};
		const texts = [];
		for (const [label, transport] of Object.entries(bad)) {
			try {
				engine.open({ listener: "lan", transport, send: () => true });
				seen[label] = "accepted";
			} catch (error) {
				seen[label] = `${error.code} ${error.field}`;
				texts.push(error.message);
			}
		}
		expect(seen).toEqual(Object.fromEntries(Object.keys(bad).map((label) => [label, "BAD_ARGUMENT transport"])));
		expect(texts.every((text) => TRANSPORTS.every((name) => text.includes(`"${name}"`)))).toBe(true);
		expect(TRANSPORTS.map((transport) => typeof engine.open({ listener: "lan", transport, send: () => true }))).toEqual(["function", "function", "function", "function"]);
	});

	it("E1 same octets: 300 seeded questions give the same replies over tcp, tls and https without padding or keepalive", async () => {
		const random = seeded(115);
		const draws = [];
		const pick = (list) => {
			const value = random();
			draws.push(value);
			return list[Math.floor(value * list.length)];
		};
		const names = ["www", "WwW", "alias", "loop", "out", "gone", "apps", "a.apps", "x.y.apps", "sub", "h.sub", "multi", "missing", "x.bad"]
			.map((label) => `${label}.example.com.`)
			.concat("example.com.", "www.example.net.", "localhost.", "1.0.0.10.in-addr.arpa.");
		const queries = Array.from({ length: 300 }, (_, id) => {
			if (pick([true, false, false, false])) {
				const name = pick(["big.example.com.", "huge.example.com."]);
				return { name, type: 1, data: bytesOf({ id, name, edns: pick([null, edns(), edns({ size: 512 }), edns({ options: [cookie()] })]) }) };
			}
			const over = {
				id,
				name: pick(names),
				type: pick([1, 1, 1, 28, 5, 6, 2, 255, 16, 43, 12, 15, 252, 251, 253]),
				cls: pick([1, 1, 1, 1, 1, 3]),
				rd: pick([true, false]),
				edns: pick([null, edns(), edns({ size: 512 }), edns({ size: 4096, dnssecOk: true }), edns({ options: [cookie()] }), edns({ version: 1 })])
			};
			const kind = pick(["plain", "plain", "plain", "plain", "plain", "plain", "plain", "tsig", "no question", "another opcode"]);
			let data;
			if (kind === "tsig") data = withTsig(over);
			else if (kind === "no question") data = noQuestion({ id, edns: over.edns });
			else data = bytesOf(kind === "another opcode" ? { ...over, opcode: 2 } : over);
			return { name: over.name, type: over.type, data };
		});

		const replies = await eachTransport(async (transport) => {
			const channel = channelOf((await env()).engine, transport);
			const out = [];
			for (const query of queries) out.push(await channel.octets(query.data));
			return out;
		});
		const differing = (a, b) =>
			queries.flatMap((query, i) => (Buffer.from(a[i]).equals(Buffer.from(b[i])) ? [] : [`${i} ${query.name} ${query.type}: ${a[i].length} and ${b[i].length} octets`]));
		const large = replies.tcp.filter((bytes) => bytes.length > 1232).length;
		const different = new Set(queries.map((query) => Buffer.from(query.data.subarray(2)).toString("hex"))).size;
		console.log(`E1 seeded questions: ${queries.length} asked, ${different} different, ${large} replies over 1,232 octets`);

		// pairs, not single values: two equal values turn up by chance, two equal neighbours in a row mean the sequence repeats
		expect(new Set(draws.slice(1).map((value, i) => `${draws[i]},${value}`)).size, "the generator doesn't repeat within the run").toBe(draws.length - 1);
		// the comparison does find a difference where there is one: udp cuts the large replies
		expect({ tls: differing(replies.tcp, replies.tls), https: differing(replies.tcp, replies.https), large: large >= 20, udpFound: differing(replies.tcp, replies.udp).length > 0 }).toEqual({ tls: [], https: [], large: true, udpFound: true });
	});

	it("E1 limiter: 500 equal questions in a second from outside are all answered over tls and https", async () => {
		const udp = await flood("udp", 500);
		expect({ udpLimited: udp < 500, tls: await flood("tls", 500), https: await flood("https", 500) }).toEqual({ udpLimited: true, tls: 500, https: 500 });
	});

	it("E1 keepalive: asked for, it is answered over tcp and tls, not over udp and https", async () => {
		expect(await eachTransport(answersKeepalive)).toEqual({ udp: false, tcp: true, tls: true, https: false });
	});

	it("E1 ANY: one type over udp, every type over the other three", async () => {
		expect(await eachTransport(typesForAny)).toEqual({ udp: 1, tcp: 2, tls: 2, https: 2 });
	});

	it("E1 counters: tls and https appear with their first question, both counters from 0, in status() too", async () => {
		const { engine } = await env();
		const counted = () => {
			const { queries, replies } = engine.status().counters;
			return { queries, replies };
		};
		const before = counted();
		await channelOf(engine, "tls").octets(bytesOf({ edns: edns() }));
		const tls = counted();
		// a message that is dropped still makes both counters
		await channelOf(engine, "https").octets(new Uint8Array(3));
		const https = counted();
		const zero = { udp: 0, tcp: 0 };
		expect({ before, tls, https }).toEqual({
			before: { queries: zero, replies: zero },
			tls: { queries: { ...zero, tls: 1 }, replies: { ...zero, tls: 1 } },
			https: { queries: { ...zero, tls: 1, https: 1 }, replies: { ...zero, tls: 1, https: 0 } }
		});
	});

	it("E1 send: a client that has gone and a send that throws are counted the same way over all four", async () => {
		const seen = await eachTransport(async (transport) => {
			const out = {};
			for (const [how, send] of [
				["gone", () => false],
				[
					"throws",
					() => {
						throw new Error("socket closed");
					}
				]
			]) {
				const { engine, counters } = await env();
				const receive = engine.open({ listener: "lan", transport, send });
				let thrown = null;
				try {
					await receive(bytesOf({ edns: edns({ options: [padding()] }) }), from(), { address: "10.0.10.11", port: 53 });
				} catch (error) {
					thrown = String(error);
				}
				const c = counters();
				out[how] = { thrown, send: c.dropped.send, fault: c.fault, replies: c.replies[transport], rcode: c.rcode };
			}
			return out;
		});
		const one = { gone: { thrown: null, send: 1, fault: 0, replies: 0, rcode: {} }, throws: { thrown: null, send: 1, fault: 1, replies: 0, rcode: {} } };
		expect(seen).toEqual({ udp: one, tcp: one, tls: one, https: one });
	});
});
