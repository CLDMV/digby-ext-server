/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7d-off-rows.mjs
 *	@Date: 2026-12-24T16:00:00-08:00 (1798156800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-24T16:00:00-08:00 (1798156800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The rows of slice S7d (CLDMV/digby#13): a switched-off zone is answered as if it weren't there, what a client that may
 * see it keeps about its names is limited to 60 seconds, and the names that must never leave the network stay inside. Rows D1 to D12;
 * the random row D13 is in `s7d-off-random-rows.mjs`.
 */

import { answer } from "../../src/lib/engine/answer.mjs";
import { address, findZone, kindOf, stops } from "../../src/lib/engine/zone.mjs";
import { LANC, OUT, asks, down, edns, env, follow, hosted, lan, out, short, sides, soaOf, text, wire } from "../helpers/s7b-env.mjs";
import { T, alias, client, cut, glue, host, indexOf, lines, node, options, outside, part, recA, recCname, recNsec, recSig, record, routed, rr } from "../helpers/s3-zones.mjs";
import { zone } from "../helpers/snapshots.mjs";

export const rows = [];
const row = (title, run, expect, timeout = 10_000) => rows.push({ title, run, expect, timeout });

const ask = (name, over = {}) => ({ name, ...over });
const signed = (name, over = {}) => ({ name, edns: edns({ dnssecOk: true }), ...over });
/** An index of some snapshots with some zones switched off. */
const off = (zones, names = [], hidden = false) => indexOf(zones, { disabled: names.map((name) => ({ zone: name, hidden })) });
/** The last reply, record by record; `serial` is the one of a SOA in authority. */
function full(api) {
	const reply = wire.decode(api.channel.sent[api.channel.sent.length - 1].bytes);
	return {
		rcode: reply.rcode,
		answers: reply.answers.map(text),
		authorities: reply.authorities.map(text),
		additionals: reply.additionals.filter((r) => r.type === T.A || r.type === T.AAAA).map(text),
		serial: reply.authorities.filter((r) => r.type === T.SOA).map((r) => r.data.serial)
	};
}
/** Ask, let every call end, and give the reply record by record. */
async function get(api, over, source = lan(), give = undefined) {
	api.ask(over, source);
	await api.pump(give);
	return full(api);
}
/** A reply as `[rcode, answers, authorities]`. */
const three = (reply) => [reply.rcode, reply.answers, reply.authorities];
const hex = (api) => api.channel.sent.map((sent) => Buffer.from(sent.bytes).toString("hex"));
/** Every call: name, type and the id of its route. */
const routes = (api) => api.calls.map((call) => `${call.question.name} ${call.question.type} ${call.options.route?.id ?? "-"}`);
const everyone = (client_, version = 1) => Object.freeze({ version, classify: () => client_ });

row(
	"D1 (3.56) a switched-off zone, visible or not, is as if it weren't there: findZone, stops and the reply, on the LAN and outside",
	async () => {
		const parents = { hosted: [hosted("example.com.", { "www.example.com.": host("10.0.10.20") })], forward: [routed("example.com.", "forward")], none: [] };
		const different = [];
		const codes = new Set();
		const below = {};
		for (const [parent, zones] of Object.entries(parents)) {
			for (const hidden of [false, true]) {
				const indexes = [off(zones, ["off.example.com."], hidden), off(zones)];
				const apis = [await env({ index: indexes[0] }), await env({ index: indexes[1] })];
				for (const name of ["off.example.com.", "x.off.example.com.", "example.com."]) {
					for (const [who, isLan, source] of [["lan", true, lan()], ["out", false, out()]]) {
						const seen = [];
						for (let i = 0; i < 2; i++) {
							const found = findZone(indexes[i], name, { lan: isLan });
							apis[i].ask(ask(name), source);
							await apis[i].pump();
							const reply = apis[i].last();
							for (const code of reply.error) codes.add(code);
							seen.push(JSON.stringify([found?.key ?? null, found === null ? null : kindOf(found), stops(indexes[i], name, { lan: isLan, route: null, type: T.A }), short(reply)]));
						}
						if (seen[0] !== seen[1]) different.push(`${parent} ${hidden} ${who} ${name}: ${seen[0]} / ${seen[1]}`);
						if (name === "x.off.example.com." && who === "lan" && !hidden) below[parent] = short(apis[0].last());
					}
				}
			}
		}
		// the calls of the lines of s3-zone that expected a kind of its own
		const all = indexOf([hosted("example.com.", {})], {
			disabled: [
				{ zone: "off.example.com.", hidden: false },
				{ zone: "private.example.com.", hidden: true }
			]
		});
		const net = indexOf([hosted("held.example.net.", {})], { disabled: [{ zone: "off.example.net.", hidden: false }] });
		const kindAt = (name, isLan) => {
			const found = findZone(all, name, { lan: isLan });
			return found === null ? null : kindOf(found);
		};
		const deleted = [
			kindAt("x.off.example.com.", true),
			kindAt("x.off.example.com.", false),
			kindAt("x.private.example.com.", true),
			stops(net, "a.off.example.net.", { lan: true, route: null, type: T.A })
		];
		return { different, codes: [...codes], below, deleted };
	},
	{ different: [], codes: [], below: { hosted: "3 []", forward: "0 [] 203.0.113.7", none: "0 [] 203.0.113.7" }, deleted: ["primary", "primary", "primary", false] },
	30_000
);

row(
	"D2 (3.62) a hosted parent with a cut at the switched-off zone or above it: the delegated servers or the referral, and the parent's DS side",
	async () => {
		const parent = () => hosted("example.com.", { "sub.example.com.": cut("ns.sub.example.com."), "ns.sub.example.com.": glue(rr(T.A, 300, { address: "10.0.10.53" })) });
		const answers = (question) => (question.type === T.DS ? part({ authorities: [soaOf("sub.example.com.")] }) : part({ answers: [recA(question.name, "203.0.113.7")] }));
		const result = {};
		for (const zoneName of ["sub.example.com.", "deep.sub.example.com."]) {
			for (const recursion of [true, false]) {
				const seen = [];
				for (const over of [ask(zoneName), ask(`x.${zoneName}`), ask(zoneName, { type: T.DS })]) {
					const api = await env({ index: off([parent()], [zoneName]), views: everyone({ ...LANC, recursion }), answers });
					const reply = await get(api, over);
					seen.push([...three(reply), reply.additionals, api.asked()]);
				}
				result[`${zoneName} ${recursion}`] = seen;
			}
		}
		return result;
	},
	(() => {
		const got = (name, asked) => [0, [`${name} 60 A 203.0.113.7`], [], [], [`${asked}@sub.example.com.`]];
		const referral = [0, [], ["sub.example.com. 60 2"], ["ns.sub.example.com. 60 A 10.0.10.53"], []];
		const parents = [0, [], ["example.com. 60 SOA"], [], []];
		return {
			"sub.example.com. true": [got("sub.example.com.", "sub.example.com."), got("x.sub.example.com.", "x.sub.example.com."), parents],
			"sub.example.com. false": [referral, referral, parents],
			"deep.sub.example.com. true": [got("deep.sub.example.com.", "deep.sub.example.com."), got("x.deep.sub.example.com.", "x.deep.sub.example.com."), [0, [], ["sub.example.com. 60 SOA"], [], ["deep.sub.example.com.@sub.example.com."]]],
			"deep.sub.example.com. false": [referral, referral, referral]
		};
	})()
);

/** The parent of D3, hosted: records of three TTLs, an alias, and a cut with glue below the switched-off `off.example.com.`. */
const timed = (ttl, address) => node(rr(T.A, ttl, { address }));
const INSIDE = { "t3600.off.example.com.": timed(3600, "10.0.10.1"), "t60.off.example.com.": timed(60, "10.0.10.2"), "t5.off.example.com.": timed(5, "10.0.10.3") };

row(
	"D3 (3.63) the 60 seconds in a hosted zone: a name of the chain inside, a DS answer below one, an NXDOMAIN above one; every section; the zone's records stay",
	async () => {
		const parent = hosted("example.com.", { ...INSIDE, "al.example.com.": alias("t3600.off.example.com."), "c.off.example.com.": cut("ns.c.off.example.com."), "ns.c.off.example.com.": glue(rr(T.A, 3600, { address: "10.0.10.53" })) }, { minimum: 10800 });
		const zones = [parent, hosted("b.both.example.com.", {}), hosted("z.mid.example.org.", {}, { minimum: 10800 })];
		const offs = ["off.example.com.", "deep.gone.example.com.", "a.both.example.com.", "mid.example.org."];
		const result = {};
		for (const transport of ["udp", "tcp"]) {
			const api = await env({ index: off(zones, offs), transport });
			const run = async () => {
				const seen = {};
				for (const name of ["t3600.off", "t60.off", "t5.off", "al", "gone", "none", "both"]) seen[name] = three(await get(api, ask(`${name}.example.com.`)));
				const referral = await get(api, ask("x.c.off.example.com.", { rd: false }));
				seen.referral = [referral.authorities, referral.additionals];
				seen.ds = three(await get(api, ask("z.mid.example.org.", { type: T.DS })));
				await get(api, ask("gone.example.com."));
				seen.minimum = wire.decode(api.channel.sent[api.channel.sent.length - 1].bytes).authorities[0]?.data.minimum;
				return seen;
			};
			const offSeen = await run();
			// switched on again, as a zone of its own with the same records
			api.push(off([...zones, hosted("off.example.com.", INSIDE)]));
			const on = [];
			for (const name of ["t3600", "t60", "t5"]) on.push((await get(api, ask(`${name}.off.example.com.`))).answers[0]);
			// and without any of it: the parent's own records are what they were
			api.push(off([parent, hosted("z.mid.example.org.", {}, { minimum: 10800 })]));
			const after = {};
			for (const name of ["t3600.off", "gone", "none"]) after[name] = three(await get(api, ask(`${name}.example.com.`)));
			const referral = await get(api, ask("x.c.off.example.com.", { rd: false }));
			after.referral = [referral.authorities, referral.additionals];
			result[transport] = { off: offSeen, on, after };
		}
		return result;
	},
	(() => {
		const a = (name, ttl, address) => `${name} ${ttl} A ${address}`;
		const t = "t3600.off.example.com.";
		const soa = (ttl) => [`example.com. ${ttl} SOA`];
		const expected = {
			off: {
				"t3600.off": [0, [a(t, 60, "10.0.10.1")], []],
				"t60.off": [0, [a("t60.off.example.com.", 60, "10.0.10.2")], []],
				"t5.off": [0, [a("t5.off.example.com.", 5, "10.0.10.3")], []],
				al: [0, [`al.example.com. 60 CNAME ${t}`, a(t, 60, "10.0.10.1")], []],
				gone: [3, [], soa(60)],
				none: [3, [], soa(3600)],
				both: [0, [], soa(3600)],
				referral: [["c.off.example.com. 60 2"], [a("ns.c.off.example.com.", 60, "10.0.10.53")]],
				ds: [0, [], ["z.mid.example.org. 60 SOA"]],
				minimum: 10800
			},
			on: [a(t, 3600, "10.0.10.1"), a("t60.off.example.com.", 60, "10.0.10.2"), a("t5.off.example.com.", 5, "10.0.10.3")],
			after: {
				"t3600.off": [0, [a(t, 3600, "10.0.10.1")], []],
				gone: [3, [], soa(3600)],
				none: [3, [], soa(3600)],
				referral: [["c.off.example.com. 3600 2"], [a("ns.c.off.example.com.", 3600, "10.0.10.53")]]
			}
		};
		return { udp: expected, tcp: expected };
	})()
);

row(
	"D3 (3.63) the 60 seconds on the public side: NSEC and NSEC3 of a signer above, a DNAME above, nothing else; the cache keeps its TTLs",
	async () => {
		const sig = (name, covered, signer = "example.net.") => recSig(name, covered, signer, { ttl: 3600 });
		const nsec = (name, signer) => [recNsec(name, `z${name}`, [1], 3600), sig(name, T.NSEC, signer)];
		const nsec3 = record("abc.example.net.", 50, { hashAlgorithm: 1, flags: 0, iterations: 0, salt: new Uint8Array(0), nextHashed: new Uint8Array(20), types: [1] }, 3600);
		// the codec has no DNAME: its data is the octets of `new.example.org.`
		const dname = record("old.example.net.", 39, { data: Uint8Array.from([3, 110, 101, 119, 7, 101, 120, 97, 109, 112, 108, 101, 3, 111, 114, 103, 0]) }, 3600);
		const soa = () => [soaOf("example.net.", 3600, 10800), sig("example.net.", T.SOA)];
		const answers = (question) => {
			if (question.name === "zz.example.net.") return part({ answers: nsec("zz.example.net.") });
			if (question.name === "nope.example.net.") return part({ rcode: 3, authorities: [...soa(), ...nsec("a.example.net.")] });
			if (question.name === "three.example.net.") return part({ rcode: 3, authorities: [...soa(), nsec3, sig("abc.example.net.", 50)] });
			if (question.name === "x.old.example.net.") return part({ answers: [dname, sig("old.example.net.", 39), recCname(question.name, "x.new.example.org.", 3600), recA("x.new.example.org.", "203.0.113.7", 3600)] });
			if (question.name === "zz.example.org.") return part({ answers: nsec("zz.example.org.", "example.org.") });
			return part({ answers: [recA(question.name, "203.0.113.7", 3600)] });
		};
		const api = await env({ index: off([], ["lan.example.net.", "host.old.example.net."]), answers });
		const run = async () => {
			const seen = [];
			for (const over of [signed("zz.example.net.", { type: T.NSEC }), signed("nope.example.net."), signed("three.example.net."), signed("x.old.example.net."), signed("zz.example.org.", { type: T.NSEC }), signed("app.example.net.")]) {
				seen.push(three(await get(api, over)));
			}
			return seen;
		};
		const first = await run();
		await get(api, signed("zz.example.net.", { type: T.NSEC }));
		const original = wire.decode(api.channel.sent[api.channel.sent.length - 1].bytes).answers.find((r) => r.type === T.RRSIG).data.originalTtl;
		const calls = api.calls.length;
		api.push(off([]));
		return { first, original, on: await run(), calls: [calls, api.calls.length] };
	},
	(() => {
		const seen = (ttl) => [
			[0, [`zz.example.net. ${ttl} NSEC zzz.example.net.`, `zz.example.net. ${ttl} RRSIG NSEC`], []],
			[3, [], ["example.net. 3600 SOA", "example.net. 3600 RRSIG SOA", `a.example.net. ${ttl} NSEC za.example.net.`, `a.example.net. ${ttl} RRSIG NSEC`]],
			[3, [], ["example.net. 3600 SOA", "example.net. 3600 RRSIG SOA", `abc.example.net. ${ttl} 50`, `abc.example.net. ${ttl} RRSIG 50`]],
			[0, [`old.example.net. ${ttl} 39`, `old.example.net. ${ttl} RRSIG 39`, "x.old.example.net. 3600 CNAME x.new.example.org.", "x.new.example.org. 3600 A 203.0.113.7"], []],
			[0, ["zz.example.org. 3600 NSEC zzz.example.org.", "zz.example.org. 3600 RRSIG NSEC"], []],
			[0, ["app.example.net. 3600 A 203.0.113.7"], []]
		];
		return { first: seen(60), original: 3600, on: seen(3600), calls: [6, 6] };
	})()
);

/** Run the same questions against each state of the private zone; say which states gave other octets or other calls. */
async function same(states, parent, questions, views, answers) {
	const seen = [];
	for (const [zones, names] of states) {
		const api = await env({ index: off([...zones, ...parent], names, true), views, answers });
		for (const over of questions) await get(api, over, out());
		seen.push({ octets: hex(api), calls: routes(api), longest: api.replies().some((reply) => [...reply.answers, ...reply.authorities].some((line) => line.split(" ")[1] === "3600")) });
	}
	const different = seen.flatMap((state, i) => (JSON.stringify(state.octets) === JSON.stringify(seen[0].octets) && JSON.stringify(state.calls) === JSON.stringify(seen[0].calls) ? [] : [i]));
	return { different, longest: seen[0].longest };
}

row(
	"D4 outside: a private zone on, switched off, and switched off as it came from a failed one give the same octets and the same calls",
	async () => {
		const name = "lan.example.com.";
		const nodes = { "host.lan.example.com.": host("10.0.10.20") };
		const states = [
			[[hosted(name, nodes, { hidden: true })], []],
			[[], [name]],
			[[zone({ name, hidden: true, disabled: true })], []]
		];
		const al = { "al.example.com.": alias("host.lan.example.com.") };
		const parents = {
			hosted: [hosted("example.com.", al)],
			cut: [hosted("example.com.", { ...al, "lan.example.com.": cut("ns.lan.example.com."), "ns.lan.example.com.": glue(rr(T.A, 3600, { address: "10.0.10.53" })) })],
			forward: [routed("example.com.", "forward")],
			none: []
		};
		const questions = [ask(name), ask("host.lan.example.com."), ask("example.com."), ask(name, { type: T.DS, edns: edns({ dnssecOk: true }) }), ask("al.example.com."), ask("app.example.net.")];
		const answers = (question, options_) => {
			if (question.type === T.DS) return part({ authorities: [soaOf("com.", 3600, 3600)] });
			if (question.name === "example.com.") return part({ rcode: 3, authorities: [soaOf("com.", 3600, 3600)] });
			if (question.name === "app.example.net.") return follow(options_, question.name, "host.lan.example.com.", "203.0.113.7", 3600);
			return part({ answers: [recA(question.name, "203.0.113.7", 3600)] });
		};
		const result = {};
		for (const [kind, parent] of Object.entries(parents)) {
			for (const recursion of [true, false]) result[`${kind} ${recursion}`] = await same(states, parent, questions, sides({ ...OUT, recursion }), answers);
		}
		return result;
	},
	Object.fromEntries(
		["hosted", "cut", "forward", "none"].flatMap((kind) => [true, false].map((recursion) => [`${kind} ${recursion}`, { different: [], longest: kind === "hosted" || kind === "cut" || recursion }]))
	),
	30_000
);

row(
	"D4 outside: 10.in-addr.arpa. as the private zone under a forwarded in-addr.arpa. and under one that delegates it",
	async () => {
		const name = "10.in-addr.arpa.";
		const states = [
			[[hosted(name, {}, { hidden: true })], []],
			[[], [name]],
			[[zone({ name, hidden: true, disabled: true })], []]
		];
		const questions = [ask(name), ask("1.0.0.10.in-addr.arpa."), ask("in-addr.arpa."), ask(name, { type: T.DS, edns: edns({ dnssecOk: true }) })];
		const answers = (question) => part({ answers: question.type === T.DS ? [] : [recA(question.name, "203.0.113.7", 3600)], authorities: question.type === T.DS ? [soaOf("in-addr.arpa.", 3600, 3600)] : [] });
		return {
			forwarded: await same(states, [routed("in-addr.arpa.", "forward")], questions, sides(), answers),
			delegated: await same(states, [hosted("in-addr.arpa.", { "10.in-addr.arpa.": cut("ns.example.net.") })], questions, sides(), answers)
		};
	},
	{ forwarded: { different: [], longest: true }, delegated: { different: [], longest: true } }
);

row(
	"D4 outside: a question waits while the private zone is switched off or on, and ends as after a push that changed nothing",
	async () => {
		const name = "lan.example.com.";
		const zones = { on: () => off([hosted(name, { "host.lan.example.com.": host("10.0.10.20") }, { hidden: true })]), off: () => off([], [name], true) };
		const answers = (question, options_) =>
			question.name === "app.example.net." ? follow(options_, question.name, "host.lan.example.com.", "203.0.113.7", 3600) : part({ answers: [recA(question.name, "203.0.113.7", 3600)] });
		const different = [];
		let replies = 0;
		for (const [from, to] of [["on", "off"], ["off", "on"]]) {
			for (const give of [undefined, down]) {
				const seen = [];
				for (const next of [to, from]) {
					const api = await env({ index: zones[from](), answers });
					api.ask(ask("host.lan.example.com."), out(50));
					api.ask(ask("app.example.net."), out(51));
					api.push(zones[next]());
					await api.pump(give);
					replies += api.channel.sent.length;
					seen.push(JSON.stringify([hex(api), routes(api)]));
				}
				if (seen[0] !== seen[1]) different.push(`${from} to ${to}, ${give === down ? "fails" : "succeeds"}`);
			}
		}
		return { different, replies };
	},
	{ different: [], replies: 16 }
);

row(
	"D5 address() for a host in a private zone says the same on and off, for every kind of `from`",
	async () => {
		const name = "lan.example.com.";
		const states = { on: off([hosted(name, { "ns.lan.example.com.": host("10.0.10.53") }, { hidden: true })]), off: off([], [name], true) };
		const froms = [null, { kind: "stub", zone: "x.example." }, { kind: "delegation", zone: "x.example." }, { kind: "server", zone: "x.example." }];
		const all = (index, who) => froms.map((from) => address(index, who, "ns.lan.example.com.", from));
		return { on: all(states.on, outside()), off: all(states.off, outside()), lanOff: all(states.off, client()) };
	},
	(() => {
		const outsideSays = [null, { addresses: [] }, { addresses: [] }, { addresses: [] }];
		return { on: outsideSays, off: outsideSays, lanOff: [null, null, null, null] };
	})()
);

row(
	"D5 hiddenAt: a visible switched-off zone is passed over, a private one counts on and off, in every order above the name",
	async () => {
		const { hiddenAt } = await import("../../src/lib/engine/zone.mjs");
		const depths = ["c.example.com.", "b.c.example.com.", "a.b.c.example.com."];
		const name = "x.a.b.c.example.com.";
		const from = { kind: "stub", zone: "x.example." };
		const result = {};
		// outer to inner: V an enabled visible zone, H the private one, O a visible switched-off one
		for (const order of ["VHO", "VOH", "HVO", "HOV", "OVH", "OHV"]) {
			const at = (letter) => depths[order.indexOf(letter)];
			const visible = [hosted(at("V"), {})];
			const gone = { zone: at("O"), hidden: false };
			const on = indexOf([...visible, hosted(at("H"), {}, { hidden: true })], { disabled: [gone] });
			const offNow = indexOf(visible, { disabled: [gone, { zone: at("H"), hidden: true }] });
			result[order] = [hiddenAt(on, name), hiddenAt(offNow, name), JSON.stringify(address(on, outside(), name, from)) === JSON.stringify(address(offNow, outside(), name, from))];
		}
		const alone = (hidden) => hiddenAt(off([], ["lan.example.com."], hidden), "ns.lan.example.com.");
		return {
			...result,
			alone: [alone(true), alone(false)],
			enabled: [hiddenAt(off([hosted("lan.example.com.", {}, { hidden: true })]), "ns.lan.example.com."), hiddenAt(off([hosted("lan.example.com.", {})]), "ns.lan.example.com.")],
			root: [hiddenAt(off([], ["."], true), "example.net."), hiddenAt(off([routed(".", "forward", { hidden: true })]), "example.net."), hiddenAt(off([]), "example.net.")]
		};
	},
	{
		VHO: [true, true, true],
		VOH: [true, true, true],
		HVO: [false, false, true],
		HOV: [false, false, true],
		OVH: [true, true, true],
		OHV: [false, false, true],
		alone: [true, false],
		enabled: [true, false],
		root: [true, true, false]
	}
);

row(
	"D6 outside, a zone that isn't private and is switched off: at most 60 for its names, and nothing else limited",
	async () => {
		const answers = (question) => part({ answers: [recA(question.name, "203.0.113.7", 3600)] });
		const none = await env({ index: off([], ["off.example.com."]), answers });
		const under = await env({ index: off([hosted("example.com.", {}, { minimum: 3600 })], ["off.example.com."]), answers });
		return [
			(await get(none, ask("x.off.example.com."), out())).answers,
			(await get(none, ask("app.example.net."), out())).answers,
			three(await get(under, ask("x.off.example.com."), out()))
		];
	},
	[["x.off.example.com. 60 A 203.0.113.7"], ["app.example.net. 3600 A 203.0.113.7"], [3, [], ["example.com. 60 SOA"]]]
);

/** The proof of no DS at `home.arpa.`, as public DNS gives it. */
const PROOF = () => part({ authorities: [soaOf("arpa."), recNsec("home.arpa.", "in-addr.arpa.", [2, 46, 47])], authenticated: true });
const DS_HOME = signed("home.arpa.", { type: T.DS });

row(
	"D7 (3.64) home.arpa. switched off: the built-in zone answers with TTL 60 and only the DS asks, with a forward zone . or a switched-off .",
	async () => {
		const states = { plain: off([], ["home.arpa."]), forward: off([routed(".", "forward")], ["home.arpa."]), rootOff: off([], ["home.arpa.", "."]) };
		const result = {};
		for (const [state, index] of Object.entries(states)) {
			const api = await env({ index, answers: PROOF });
			const seen = [];
			for (const over of [ask("home.arpa."), ask("home.arpa.", { type: T.SOA }), ask("home.arpa.", { type: T.NS }), ask("x.home.arpa.")]) seen.push(three(await get(api, over)));
			const before = api.calls.length;
			seen.push(three(await get(api, DS_HOME)));
			const pending = answer({ zones: index }, client({ recursion: true }), { name: "home.arpa.", type: T.DS, class: 1 }, options({ dnssec: { wanted: true, unchecked: false } })).pending;
			result[state] = {
				seen,
				before,
				asked: api.asked(),
				proof: pending?.proof,
				stops: stops(index, "x.home.arpa.", { lan: true, route: null, type: T.A }),
				address: address(index, client(), "x.home.arpa.", null)
			};
		}
		return result;
	},
	(() => {
		const soa = ["home.arpa. 60 SOA"];
		const expected = (asked) => ({
			seen: [
				[0, [], soa],
				[0, soa, []],
				[0, ["home.arpa. 60 2"], []],
				[3, [], soa],
				[0, [], ["arpa. 60 SOA", "home.arpa. 60 NSEC in-addr.arpa."]]
			],
			before: 0,
			asked: [asked],
			proof: true,
			stops: true,
			address: { addresses: [] }
		});
		return { plain: expected("home.arpa."), forward: expected("home.arpa.@."), rootOff: expected("home.arpa.") };
	})()
);

row(
	"D7 (3.67) zones below home.arpa. stay, x.test. with test. off, outside a private one is as none, and without recursion REFUSED",
	async () => {
		const below = await env({ index: off([hosted("lab.home.arpa.", { "host.lab.home.arpa.": host("10.0.10.7") }), hosted("a.sub.home.arpa.", {})], ["home.arpa."]) });
		const test = await env({ index: off([routed(".", "forward")], ["test."]) });
		const outsideSeen = [];
		for (const index of [off([routed(".", "forward")], ["home.arpa."], true), off([routed(".", "forward")])]) {
			const api = await env({ index });
			await get(api, ask("home.arpa."), out());
			await get(api, ask("x.home.arpa."), out());
			outsideSeen.push(JSON.stringify([hex(api), routes(api)]));
		}
		const noRecursion = await env({ index: off([routed(".", "forward")], ["home.arpa."]), views: everyone({ ...LANC, recursion: false }) });
		return {
			lab: [(await get(below, ask("host.lab.home.arpa."))).answers, three(await get(below, ask("sub.home.arpa."))), below.calls.length],
			test: [three(await get(test, ask("x.test."))), test.calls.length],
			outside: outsideSeen[0] === outsideSeen[1],
			noRecursion: [short(await get(noRecursion, ask("home.arpa.")).then(() => noRecursion.last())), short(await get(noRecursion, ask("x.home.arpa.")).then(() => noRecursion.last()))]
		};
	},
	{
		lab: [["host.lab.home.arpa. 3600 A 10.0.10.7"], [0, [], ["home.arpa. 60 SOA"]], 0],
		test: [[3, [], ["test. 60 SOA"]], 0],
		outside: true,
		noRecursion: ["5 []", "5 []"]
	}
);

row(
	"D8 (3.66) a reserved name under a switched-off zone goes only where a stored zone that is on would not send it away",
	async () => {
		const ptr = async (zones, offs, name) => {
			const api = await env({ index: off(zones, offs), answers: (question) => part({ answers: [record(question.name, T.PTR, { target: "host.example.com." }, 3600)] }) });
			const reply = await get(api, ask(name, { type: T.PTR }));
			return [...three(reply), reply.serial, api.asked()];
		};
		const REVERSE = "1.0.0.10.in-addr.arpa.";
		return {
			rootOff: await ptr([routed("in-addr.arpa.", "forward")], ["."], REVERSE),
			underForward: await ptr([routed("in-addr.arpa.", "forward")], ["10.in-addr.arpa."], REVERSE),
			underRoot: await ptr([routed(".", "forward")], ["10.in-addr.arpa."], REVERSE),
			hostedNoCut: await ptr([hosted("home.arpa.", {})], ["lab.home.arpa."], "x.lab.home.arpa."),
			hostedCut: await ptr([hosted("home.arpa.", { "lab.home.arpa.": cut("ns.example.net.") })], ["lab.home.arpa."], "x.lab.home.arpa."),
			reverseCut: await ptr([hosted("in-addr.arpa.", { "10.in-addr.arpa.": cut("ns.example.net.") })], ["10.in-addr.arpa."], REVERSE)
		};
	},
	{
		rootOff: [0, ["1.0.0.10.in-addr.arpa. 3600 12"], [], [], ["1.0.0.10.in-addr.arpa.@in-addr.arpa."]],
		underForward: [3, [], ["10.in-addr.arpa. 60 SOA"], [1], []],
		underRoot: [3, [], ["10.in-addr.arpa. 60 SOA"], [1], []],
		hostedNoCut: [3, [], ["home.arpa. 60 SOA"], [7], []],
		hostedCut: [3, [], ["home.arpa. 60 SOA"], [1], []],
		reverseCut: [3, [], ["10.in-addr.arpa. 60 SOA"], [1], []]
	}
);

row(
	"D8 (3.66) at the listed name: a forwarder or delegated servers there are not believed about a name in a switched-off zone below",
	async () => {
		const result = {};
		const states = {
			forwarded: { zones: [routed("home.arpa.", "forward")], off: "lab.home.arpa.", asked: "a.home.arpa.", target: "x.lab.home.arpa.", kind: "forward", route: "home.arpa." },
			delegated: { zones: [hosted("home.arpa.", { "sub.home.arpa.": cut("ns.example.net.") })], off: "x.sub.home.arpa.", asked: "h.sub.home.arpa.", target: "y.x.sub.home.arpa.", kind: "delegation", route: "sub.home.arpa." }
		};
		for (const [state, { zones, off: name, asked, target, kind, route }] of Object.entries(states)) {
			const index = off(zones, [name]);
			// a resolver that doesn't look at `stop`: the engine cuts what it brought itself
			const api = await env({ index, answers: (question) => part({ answers: [recCname(question.name, target), recA(target, "203.0.113.7")] }) });
			const used = { kind, id: "x", zone: route };
			result[state] = {
				reply: three(await get(api, ask(asked))),
				asked: api.asked(),
				stops: stops(index, target, { lan: true, route: used, type: T.A }),
				address: address(index, client(), target, used)
			};
		}
		// a delegation outside the switched-off zone whose server is named inside it keeps its glue
		const NS = "ns.x.sub.home.arpa.";
		const served = await env({ index: off([hosted("home.arpa.", { "sub.home.arpa.": cut(NS), [NS]: glue(rr(T.A, 3600, { address: "10.0.10.53" })) })], ["x.sub.home.arpa."]) });
		const reply = await get(served, ask("h.sub.home.arpa."));
		result.server = { answers: reply.answers, asked: served.asked(), servers: served.calls.map((call) => call.options.route?.servers) };
		return result;
	},
	(() => {
		const each = (asked, target, zoneName) => ({
			reply: [3, [`${asked} 60 CNAME ${target}`], ["home.arpa. 60 SOA"]],
			asked: [`${asked}@${zoneName}`],
			stops: true,
			address: { addresses: [] }
		});
		return {
			forwarded: each("a.home.arpa.", "x.lab.home.arpa.", "home.arpa."),
			delegated: each("h.sub.home.arpa.", "y.x.sub.home.arpa.", "sub.home.arpa."),
			server: { answers: ["h.sub.home.arpa. 300 A 203.0.113.7"], asked: ["h.sub.home.arpa.@sub.home.arpa."], servers: [[{ name: "ns.x.sub.home.arpa.", addresses: ["10.0.10.53"] }]] }
		};
	})()
);

row(
	"D8 (3.66) DS under a switched-off zone: at most 60, for a zone of ours below example.com. and for the root's DS of home.arpa.",
	async () => {
		const api = await env({ index: off([hosted("lan.example.com.", { "host.lan.example.com.": host("10.0.10.20") })], ["example.com."]) });
		const a = (await get(api, ask("host.lan.example.com."))).answers;
		const ds = three(await get(api, ask("lan.example.com.", { type: T.DS })));
		const delegated = cut("ns.example.net.");
		const root = hosted(".", { "home.arpa.": { ...delegated, rrsets: { ...delegated.rrsets, 43: { ttl: 3600, records: [{ keyTag: 1, algorithm: 13, digestType: 2, digest: "0102" }] } } } });
		const result = answer({ zones: off([root, hosted("home.arpa.", {})], ["arpa."]) }, client({ recursion: true }), { name: "home.arpa.", type: T.DS, class: 1 }, options({ dnssec: { wanted: true, unchecked: false } }));
		return { a, ds, root: [result.rcode, lines(result.answers), result.pending], calls: api.calls.length };
	},
	{ a: ["host.lan.example.com. 3600 A 10.0.10.20"], ds: [0, [], ["lan.example.com. 60 SOA"]], root: [0, ["home.arpa. 60 DS 1"], null], calls: 0 }
);

row(
	"D9 (7.17, 7.35) off, on and off again with the answers cached: fresh and stale, at, below and above the zone, on the LAN and outside",
	async () => {
		const offNow = () => off([], ["off.example.com."]);
		const api = await env({ index: offNow(), answers: () => part({ rcode: 3, authorities: [soaOf(".", 3600, 3600)] }) });
		const phase = async (give) => {
			const seen = [];
			for (const name of ["off.example.com.", "x.off.example.com.", "example.com."]) {
				for (const source of [lan(), out()]) seen.push(`${await asks(api, ask(name), source, give)} ${api.last().authorities.join(",")}`);
			}
			return seen;
		};
		const first = await phase();
		api.push(off([hosted("off.example.com.", {})]));
		const on = await phase();
		api.push(offNow());
		const again = await phase();
		const calls = api.calls.length;
		api.clock.advance(3_601_000);
		return { first, on, again, calls, stale: await phase(down) };
	},
	(() => {
		const six = (line) => Array.from({ length: 6 }, () => line);
		const twice = (line) => [line, line];
		return {
			first: six("3 [] . 60 SOA"),
			on: [...twice("0 [] off.example.com. 300 SOA"), ...twice("3 [] off.example.com. 300 SOA"), ...twice("0 [] . 3600 SOA")],
			again: six("3 [] . 60 SOA"),
			calls: 6,
			stale: six("3 [19] . 30 SOA")
		};
	})(),
	30_000
);

row(
	"D10 (7.40) the 60 seconds by the clock: cached answers go out with 60 and then what is left, and a cache behind has the new address within 60",
	async () => {
		const name = "host.lan.example.com.";
		const answers = (question) =>
			question.type === T.DS
				? part({ answers: [record(question.name, T.DS, { keyTag: 1, algorithm: 13, digestType: 2, digest: new Uint8Array([1, 2]) }, 3600)] })
				: part({ answers: [recA(question.name, "203.0.113.7", 3600)] });
		const offNow = () => off([], ["lan.example.com."]);
		const onNow = () => off([hosted("lan.example.com.", { [name]: host("10.0.10.20") })]);
		const api = await env({ index: offNow(), answers });
		const both = async () => [(await get(api, ask(name))).answers, (await get(api, ask("lan.example.com.", { type: T.DS }))).answers];
		const at0 = await both();
		// the entries themselves keep their TTLs
		api.push(off([]));
		const kept = await both();
		api.push(offNow());
		api.clock.advance(3_570_000);
		const later = await both();
		const calls = api.calls.length;
		api.push(onNow());
		const on = await get(api, ask(name));

		// a cache behind the engine asks only when what it holds has run out, once a second
		const model = await env({ index: offNow(), answers });
		let held = null;
		let until = 0;
		let got = null;
		for (let second = 0; second <= 130 && got === null; second++) {
			if (second === 1) model.push(onNow());
			if (second >= until) {
				const reply = await get(model, ask(name));
				const [, ttl, , value] = reply.answers[0].split(" ");
				held = value;
				until = second + Number(ttl);
			}
			if (held === "10.0.10.20") got = second;
			model.clock.advance(1000);
		}
		return { at0, kept, later, calls, on: on.answers, after: got - 1 };
	},
	(() => {
		const both = (ttl) => [[`host.lan.example.com. ${ttl} A 203.0.113.7`], [`lan.example.com. ${ttl} DS 1`]];
		return { at0: both(60), kept: both(3600), later: both(30), calls: 2, on: ["host.lan.example.com. 3600 A 10.0.10.20"], after: 59 };
	})()
);

row(
	"D11 (7.41) home.arpa. switched off: NXDOMAIN with TTL 60 directly, at the end of a public CNAME and while waiting; the name is in no call",
	async () => {
		const INSIDE_NAME = "printer.home.arpa.";
		// a resolver that doesn't look at `stop`: the engine cuts what it brought itself
		const answers = (question) => part({ answers: [recCname(question.name, INSIDE_NAME), recA(INSIDE_NAME, "203.0.113.7")] });
		const result = {};
		for (const [state, zones] of Object.entries({ plain: [], forward: [routed(".", "forward")] })) {
			const api = await env({ index: off(zones, ["home.arpa."]), answers });
			const direct = three(await get(api, ask(INSIDE_NAME)));
			const chain = three(await get(api, ask("app.example.net.")));
			const waiting = await env({ index: off([...zones, hosted("home.arpa.", { [INSIDE_NAME]: host("10.0.10.20") })]), answers });
			waiting.ask(ask("app.example.net."), lan());
			waiting.push(off(zones, ["home.arpa."]));
			await waiting.pump();
			result[state] = { direct, chain, waiting: three(full(waiting)), asked: [...api.asked(), ...waiting.asked()].filter((line) => line.includes("home.arpa")) };
		}
		const none = await env({ index: off([], ["home.arpa."]), resolver: false });
		result.none = three(await get(none, ask(INSIDE_NAME)));
		return result;
	},
	(() => {
		const direct = [3, [], ["home.arpa. 60 SOA"]];
		const chain = [3, ["app.example.net. 60 CNAME printer.home.arpa."], ["home.arpa. 60 SOA"]];
		const each = { direct, chain, waiting: chain, asked: [] };
		return { plain: each, forward: each, none: direct };
	})()
);

const NS1 = "ns1.lan.example.com.";
const WWWNET = "www.example.net.";
const lanHosted = () => hosted("lan.example.com.", { [NS1]: host("10.0.10.53") });
const lanForward = () => routed("lan.example.com.", "forward");
const CORP = "host.corp.example.com.";

/** A public name whose server is `ns1.lan.example.com.`: what it answers comes from there, when the resolver finds it at 10.0.10.53. */
const throughOurs = {
	begin: (question, options_) => {
		const said = options_.address(NS1, null);
		if (said?.route) return said.route.to.includes("10.0.10.1");
		return said?.addresses.includes("10.0.10.53") === true;
	},
	answers: (question, options_, call, reached) => {
		if (question.name === CORP) return part({ answers: [recA(CORP, "10.0.10.31")] });
		if (!reached) throw Object.assign(new Error("unreachable"), { code: "unreachable" });
		return question.name === "chain.example.net." ? follow(options_, question.name, CORP) : part({ answers: [recA(question.name, "10.0.10.60")] });
	}
};

row(
	"D12 (7.52, 7.53, 7.57) the zone with the name server is switched off: what that server said is in no reply after the push",
	async () => {
		const result = {};
		for (const [state, from] of Object.entries({ hosted: lanHosted, forward: lanForward })) {
			const gone = () => off([], ["lan.example.com."]);
			const cached = [];
			for (const expired of [false, true]) {
				const api = await env({ index: off([from()]), ...throughOurs });
				const both = async (give) => [short(await get(api, ask(WWWNET), out(), give).then(() => api.last())), short(await get(api, ask(WWWNET), lan(), give).then(() => api.last()))];
				const before = await both();
				if (expired) api.clock.advance(301_000);
				api.push(gone());
				cached.push([before, await both(expired ? down : undefined)]);
			}
			const waiting = await env({ index: off([from()]), ...throughOurs });
			waiting.ask(ask(WWWNET), lan(50));
			waiting.push(gone());
			waiting.ask(ask(WWWNET), lan(52));
			await waiting.pump();
			const chain = await env({ index: off([from(), routed("corp.example.com.", "forward")]), ...throughOurs });
			chain.ask(ask("chain.example.net."), lan());
			await chain.release((call) => call.n === 1);
			chain.push(off([routed("corp.example.com.", "forward")], ["lan.example.com."]));
			await chain.pump();
			result[state] = { cached, waiting: waiting.replies().map(short), chain: short(chain.last()) };
		}
		return result;
	},
	(() => {
		const answered = ["0 [] 10.0.10.60", "0 [] 10.0.10.60"];
		const gone = ["2 [23]", "2 [23]"];
		const each = { cached: [[answered, gone], [answered, gone]], waiting: gone, chain: "2 [23]" };
		return { hosted: each, forward: each };
	})(),
	30_000
);

row(
	"D12 (7.57) a question waiting for the switched-off zone's own server ends as a new one would, with at most 60",
	async () => {
		const name = "host.lan.example.com.";
		const answers = (question, options_) => part({ answers: [recA(question.name, options_.route ? "10.0.10.99" : "203.0.113.7")] });
		const api = await env({ index: off([lanForward()]), answers });
		api.ask(ask(name), lan());
		api.push(off([], ["lan.example.com."]));
		await api.pump();
		return { replies: api.replies().map((reply) => reply.answers), asked: api.asked() };
	},
	{ replies: [["host.lan.example.com. 60 A 203.0.113.7"]], asked: ["host.lan.example.com.@lan.example.com.", "host.lan.example.com."] }
);
