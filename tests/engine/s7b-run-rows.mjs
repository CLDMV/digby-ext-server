/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7b-run-rows.mjs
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
 * @fileoverview Rows 7.1 to 7.25 of the query engine (CLDMV/digby#13, slice S7b) as data: what a question gets that leaves the zones,
 * waits for a resolver, and runs again from the top. Each row is `{ title, run, expect, timeout }`. Row 7.12 doesn't exist and row
 * 7.17 is about a switched-off zone, which waits for decision 1.
 */

import { OUT_SAME, asks, down, edns, env, follow, hosted, lan, once, out, reject, settle, short, sides, soaOf, wire } from "../helpers/s7b-env.mjs";
import { T, alias, cut, glue, host, indexOf, part, recA, recCname, routed, rr } from "../helpers/s3-zones.mjs";

export const rows = [];
const row = (title, run, expect, timeout = 10_000) => rows.push({ title, run, expect, timeout });

const APP = "app.example.net.";
const site = (nodes = {}) => hosted("example.com.", { "www.example.com.": alias(APP), ...nodes });
const WWW = { name: "www.example.com." };
const ask = (name, over = {}) => ({ name, ...over });
const DO = { edns: edns({ dnssecOk: true }) };

row(
	"7.1 with no resolver a name outside the zones is SERVFAIL with extended error 14, and status says whether there is one",
	async () => {
		const none = await env({ resolver: false });
		const reply = await once(none, ask(APP));
		const some = await env();
		return { reply, calls: none.calls.length, resolver: [none.engine.status().resolver, some.engine.status().resolver], waiting: none.engine.status().pending.total };
	},
	{ reply: "2 [14]", calls: 0, resolver: [false, true], waiting: 0 }
);

row(
	"7.2 an answer of the resolver is sent; the same question again is answered from the cache with lower TTLs and no call",
	async () => {
		const api = await env();
		const first = (await api.answer(ask(APP))).answers;
		api.clock.advance(10_000);
		const second = (await api.answer(ask(APP))).answers;
		const { source } = api.counters();
		return { first, second, calls: api.calls.length, source: [source.resolver, source.cache] };
	},
	{ first: [`${APP} 300 A 203.0.113.7`], second: [`${APP} 290 A 203.0.113.7`], calls: 1, source: [1, 1] }
);

row(
	"7.3 an ordinary edit while a query waits: the reply is the new version, whole, with no second call",
	async () => {
		const api = await env({ zones: [site()] });
		api.ask(WWW);
		api.push(indexOf([site({ "www.example.com.": alias(APP, 60) })]));
		await api.pump();
		return { answers: api.last().answers, calls: api.calls.length, replies: api.channel.sent.length };
	},
	{ answers: [`www.example.com. 60 CNAME ${APP}`, `${APP} 300 A 203.0.113.7`], calls: 1, replies: 1 }
);

row(
	"7.4 a hosted alias to an outside name: the chain, then the resolver's records and rcode, with AA",
	async () => {
		const api = await env({ zones: [site({ "no.example.com.": alias("no.example.net.") })], answers: (question) => (question.name === APP ? part({ answers: [recA(APP, "203.0.113.7")] }) : part({ rcode: 3, authorities: [soaOf("example.net.")] })) });
		const data = await api.answer(WWW);
		const denial = await api.answer(ask("no.example.com."));
		return { data: [data.rcode, data.answers], denial: [denial.rcode, denial.answers, denial.authorities], aa: api.channel.sent.map((sent) => wire.decode(sent.bytes).flags.aa) };
	},
	{ data: [0, [`www.example.com. 3600 CNAME ${APP}`, `${APP} 300 A 203.0.113.7`]], denial: [3, ["no.example.com. 3600 CNAME no.example.net."], ["example.net. 300 SOA"]], aa: [true, true] }
);

row(
	"7.5 without RD nothing is asked: the cached answer, REFUSED for one that isn't cached or has expired, NODATA for a cached NXDOMAIN above a zone",
	async () => {
		const api = await env({ zones: [hosted("corp.internal.")], answers: (question) => (question.name === "internal." ? part({ rcode: 3, authorities: [soaOf(".")] }) : part({ answers: [recA(question.name, "203.0.113.7")] })) });
		await once(api, ask(APP));
		await once(api, ask("internal."));
		const no = { id: 99 };
		const rd = (name) => ({ name, rd: false, ...no });
		const cached = await once(api, rd(APP));
		const unknown = await once(api, rd("other.example.net."));
		const above = await once(api, rd("internal."));
		api.clock.advance(301_000);
		const expired = await once(api, rd(APP));
		return { cached, unknown, above, expired, calls: api.calls.length };
	},
	{ cached: "0 [] 203.0.113.7", unknown: "5 []", above: "0 []", expired: "5 []", calls: 2 }
);

row(
	"7.6 AD: an authenticated answer has it with DO, and with AD in the query; not without both, and not beside zone data",
	async () => {
		const api = await env({ zones: [site()], answers: (question) => part({ answers: [recA(question.name, "203.0.113.7")], authenticated: true }) });
		const withDo = (await api.answer(ask(APP, DO))).ad;
		const without = (await api.answer(ask(APP))).ad;
		const withAd = (await api.answer(ask(APP, { ad: true }))).ad;
		const mixed = (await api.answer({ ...WWW, ...DO })).ad;
		return { withDo, without, withAd, mixed };
	},
	{ withDo: true, without: false, withAd: true, mixed: false }
);

row(
	"7.7 a late answer that send refuses is counted, and the cache has it",
	async () => {
		const api = await env();
		api.ask(ask(APP));
		api.channel.full(true);
		await api.pump();
		const { dropped, replies } = api.counters();
		const refused = [dropped.send, replies.udp];
		api.channel.full(false);
		const next = await once(api, ask(APP));
		return { refused, next, calls: api.calls.length, waiting: api.engine.status().pending.total };
	},
	{ refused: [1, 0], next: "0 [] 203.0.113.7", calls: 1, waiting: 0 }
);

const HOSTLAN = "host.lan.example.com.";
const publicAlias = (question, options) => (question.name === "www.example.net." ? follow(options, question.name, HOSTLAN) : part({ answers: [recA(question.name, "203.0.113.7")] }));
const lanZone = (more = {}) => hosted("lan.example.com.", { [HOSTLAN]: host("10.0.10.20") }, more);

row(
	"7.8 a public alias into a hosted zone: the hosted address, again from the cache; the hosted name is never sent out and the cache holds the alias alone",
	async () => {
		const api = await env({ zones: [lanZone()], answers: publicAlias });
		const first = (await api.answer(ask("www.example.net."))).answers;
		const second = (await api.answer(ask("www.example.net."))).answers;
		return { first, second, asked: api.asked(), kept: api.engine.cache.dump().entries.map((entry) => [entry.name, entry.next, entry.records.length]) };
	},
	{ first: ["www.example.net. 300 CNAME host.lan.example.com.", `${HOSTLAN} 3600 A 10.0.10.20`], second: ["www.example.net. 300 CNAME host.lan.example.com.", `${HOSTLAN} 3600 A 10.0.10.20`], asked: ["www.example.net."], kept: [["www.example.net.", HOSTLAN, 1]] }
);

row(
	"7.9 the same with the zone private: a client outside the LAN, in the same view, gets the resolver's own answer and never the hosted address",
	async () => {
		const api = await env({ zones: [lanZone({ hidden: true })], views: sides(OUT_SAME), answers: publicAlias });
		const inside = (await api.answer(ask("www.example.net."))).answers;
		const outside = (await api.answer(ask("www.example.net."), out())).answers;
		// the name itself is asked for each side: a LAN client's part, cut at our zone, never serves a client outside
		return { inside, outside, asked: api.asked() };
	},
	{ inside: ["www.example.net. 300 CNAME host.lan.example.com.", `${HOSTLAN} 3600 A 10.0.10.20`], outside: ["www.example.net. 300 CNAME host.lan.example.com.", `${HOSTLAN} 300 A 203.0.113.7`], asked: ["www.example.net.", "www.example.net."] }
);

row(
	"7.10 an alias into a forward zone: the second call has that zone's route, and the public side never sees the name",
	async () => {
		const api = await env({ zones: [routed("corp.example.com.")], answers: (question, options) => (question.name === "www.example.net." ? follow(options, question.name, "host.corp.example.com.") : part({ answers: [recA(question.name, "10.0.10.30")] })) });
		const reply = await api.answer(ask("www.example.net."));
		return { answers: reply.answers, asked: api.asked() };
	},
	{ answers: ["www.example.net. 300 CNAME host.corp.example.com.", "host.corp.example.com. 300 A 10.0.10.30"], asked: ["www.example.net.", "host.corp.example.com.@corp.example.com."] }
);

row(
	"7.11 a chain back to its first hosted name is SERVFAIL; 16 links over three resolver parts are answered and 17 are SERVFAIL",
	async () => {
		const loop = await env({ zones: [site()], answers: (question, options) => follow(options, question.name, "www.example.com.") });
		const back = await loop.answer(WWW);
		const run = async (last) => {
			const zones = [hosted("example.com.", { "n.example.com.": alias("a0.example.net."), "m.example.com.": alias("b0.example.net."), "p.example.com.": alias("c0.example.net.") })];
			const parts = { a: ["m.example.com.", 4], b: ["p.example.com.", 4], c: [null, last] };
			const answers = (question) => {
				const letter = question.name[0];
				const [target, inner] = parts[letter];
				const names = Array.from({ length: inner + 1 }, (_, i) => `${letter}${i}.example.net.`);
				const links = names.slice(1).map((name, i) => recCname(names[i], name));
				return target === null ? part({ answers: [...links, recA(names[inner], "203.0.113.7")] }) : part({ answers: [...links, recCname(names[inner], target)], next: target });
			};
			const api = await env({ zones, answers });
			const reply = await api.answer(ask("n.example.com."));
			return [reply.rcode, reply.answers.length, api.calls.length];
		};
		// one link of the zone, then 5, 1, 5, 1 and the last part's own
		return { back: [back.rcode, back.answers], sixteen: await run(3), seventeen: await run(4) };
	},
	{ back: [2, []], sixteen: [0, 17, 3], seventeen: [2, 0, 3] }
);

const PRIVATE = () => {
	const nodes = { "sub.example.com.": cut("ns1.sub.example.com."), "ns1.sub.example.com.": glue(rr(T.A, 3600, { address: "10.0.10.53" })) };
	const full = hosted("example.com.", nodes);
	const { "ns1.sub.example.com.": gone, ...rest } = full.variants.all.nodes;
	void gone;
	return hosted("example.com.", nodes, { stripped: { all: { nodes: rest } } });
};
const fromCut = (question, options) => {
	if (!options.route.servers.some((server) => server.addresses.includes("10.0.10.53"))) throw reject();
	return part({ answers: [recA(question.name, "10.0.10.60")] });
};

row(
	"7.13 glue that is private: what the LAN client's server said never reaches a client outside in the same view, waiting, cached or stale",
	async () => {
		const api = await env({ zones: [PRIVATE()], views: sides(OUT_SAME), answers: fromCut });
		const name = ask("app.sub.example.com.");
		api.ask(name);
		api.ask(name, out());
		const both = api.calls.length;
		await api.pump();
		const waited = api.replies().map(short);
		const cached = [await once(api, name), await once(api, name, out())];
		api.clock.advance(301_000);
		const outside = await once(api, name, out());
		const stale = await once(api, name, lan(), down);
		const after = await once(api, name, out(), down);
		return { both, waited: waited.sort(), cached, outside, stale, after };
	},
	{ both: 2, waited: ["0 [] 10.0.10.60", "2 [23]"], cached: ["0 [] 10.0.10.60", "2 [23]"], outside: "2 [23]", stale: "0 [3] 10.0.10.60", after: "2 [23]" }
);

row(
	"7.14 two parts that take 3 s each: SERVFAIL 4 s after the query arrived, not after the second call began",
	async () => {
		const api = await env({ zones: [routed("corp.example.com.")], answers: (question, options) => follow(options, question.name, "host.corp.example.com.") });
		api.ask(ask("www.example.net."));
		api.clock.advance(3000);
		await api.release();
		api.clock.advance(999);
		await settle();
		const before = api.channel.sent.length;
		api.clock.advance(1);
		await settle();
		return { before, calls: api.calls.length, reply: short(api.last()) };
	},
	{ before: 0, calls: 2, reply: "2 [22]" }
);

row(
	"7.15 a private hosted zone answers its own DS and names for a LAN client with recursion, and the resolver is never called",
	async () => {
		const api = await env({ zones: [lanZone({ hidden: true })] });
		const ds = await api.answer(ask("lan.example.com.", { type: T.DS }));
		const address = await api.answer(ask(HOSTLAN));
		return { ds: [ds.rcode, ds.answers, ds.authorities], address: address.answers, calls: api.calls.length };
	},
	{ ds: [0, [], ["lan.example.com. 300 SOA"]], address: [`${HOSTLAN} 3600 A 10.0.10.20`], calls: 0 }
);

// Rows 7.16 to 7.22 start with `app.example.net. CNAME host.new.example.com.`, `A 203.0.113.7` cached whole, and each question is
// asked three times after each change.
const NEW = "host.new.example.com.";
const zoneNew = (address = "10.0.10.7", more = {}) => hosted("new.example.com.", { [NEW]: host(address) }, more);
const chain = (question, options) => (question.name === APP ? follow(options, APP, NEW) : part({ answers: [recA(question.name, "203.0.113.7")] }));
const primed = async (more = {}) => {
	const api = await env({ answers: chain, ...more });
	await once(api, ask(APP));
	return api;
};
const HOSTED = `0 [] ${NEW} 10.0.10.7`;
const PUBLIC = `0 [] ${NEW} 203.0.113.7`;

row(
	"7.16 a zone is added, removed and added again: the hosted address, the cached one, the hosted one, with no call",
	async () => {
		const api = await primed();
		const seen = [];
		for (const zones of [[zoneNew()], [], [zoneNew()]]) {
			api.push(indexOf(zones));
			seen.push(await asks(api, ask(APP)));
		}
		return { seen, calls: api.calls.length };
	},
	{ seen: [HOSTED, PUBLIC, HOSTED], calls: 1 }
);

row(
	"7.18 the zone turns private, then visible: a client outside gets the public and then the hosted address, a LAN client the hosted one throughout",
	async () => {
		const api = await env({ answers: chain });
		await once(api, ask(APP));
		await once(api, ask(APP), out());
		const seen = [];
		for (const hidden of [true, false]) {
			api.push(indexOf([zoneNew("10.0.10.7", { hidden })]));
			seen.push([await asks(api, ask(APP), out()), await asks(api, ask(APP))]);
		}
		return { seen, calls: api.calls.length };
	},
	{ seen: [[PUBLIC, HOSTED], [HOSTED, HOSTED]], calls: 2 }
);

row(
	"7.19 an answer cut at a zone of ours: when the zone is removed it no longer holds, the name is asked whole once, then comes from the cache",
	async () => {
		const api = await env({ zones: [zoneNew()], answers: chain });
		const there = await asks(api, ask(APP));
		api.push(indexOf([]));
		const gone = await asks(api, ask(APP));
		return { there, gone, asked: api.asked() };
	},
	{ there: HOSTED, gone: PUBLIC, asked: [APP, APP] }
);

row(
	"7.20 a cached chain that ends in NXDOMAIN or NODATA gets the hosted answer when the zone is added, and a cached NXDOMAIN of the hosted name lasts until its TTL ends",
	async () => {
		const NODATA = "app2.example.net.";
		const denial = (question) => part({ rcode: question.name === APP || question.name === NEW ? 3 : 0, answers: question.name === NEW ? [] : [recCname(question.name, NEW)], authorities: [soaOf("example.com.")] });
		const api = await env({ answers: denial });
		const before = [await once(api, ask(APP)), await once(api, ask(NODATA))];
		api.push(indexOf([zoneNew()]));
		const added = [await asks(api, ask(APP)), await asks(api, ask(NODATA))];
		api.push(indexOf([]));
		const own = [await once(api, ask(NEW))];
		api.push(indexOf([zoneNew()]));
		own.push(await asks(api, ask(NEW)));
		api.push(indexOf([]));
		own.push(await asks(api, ask(NEW)));
		const calls = api.calls.length;
		api.clock.advance(301_000);
		await once(api, ask(NEW));
		return { before, added, own, calls, later: api.calls.length };
	},
	{ before: [`3 [] ${NEW}`, `0 [] ${NEW}`], added: [HOSTED, HOSTED], own: ["3 []", "0 [] 10.0.10.7", "3 []"], calls: 3, later: 4 }
);

row(
	"7.21 the entry has expired and the resolver fails: the stale alias with the hosted address and error 3, then the stale public address",
	async () => {
		const api = await primed();
		api.clock.advance(301_000);
		api.push(indexOf([zoneNew()]));
		await once(api, ask(APP), lan(), down);
		const added = api.last();
		api.push(indexOf([]));
		await once(api, ask(APP), lan(), down);
		const removed = api.last();
		return { added: [added.answers, added.error], removed: [removed.answers, removed.error] };
	},
	{ added: [[`${APP} 30 CNAME ${NEW}`, `${NEW} 3600 A 10.0.10.7`], [3]], removed: [[`${APP} 30 CNAME ${NEW}`, `${NEW} 30 A 203.0.113.7`], [3]] }
);

row(
	"7.22 the name becomes a forward zone, its servers change, the zone fails to compile: a call with that route, one with the new route, SERVFAIL",
	async () => {
		const api = await env({ answers: (question, options, call) => (call === 1 ? follow(options, APP, NEW) : part({ answers: [recA(question.name, `10.0.10.2${call - 1}`)] })) });
		await once(api, ask(APP));
		api.push(indexOf([routed("new.example.com.", "forward", { to: ["10.0.10.1"] })]));
		const forward = await asks(api, ask(APP));
		api.push(indexOf([routed("new.example.com.", "forward", { to: ["10.0.10.2"], fingerprint: "b".repeat(64) })]));
		const changed = await asks(api, ask(APP));
		api.push(indexOf([], { failed: [{ zone: "new.example.com.", hidden: false }] }));
		const failed = await asks(api, ask(APP));
		return { forward, changed, failed, asked: api.asked(), to: api.calls.slice(1).map((call) => call.options.route.to) };
	},
	{ forward: `0 [] ${NEW} 10.0.10.21`, changed: `0 [] ${NEW} 10.0.10.22`, failed: "2 [14]", asked: [APP, `${NEW}@new.example.com.`, `${NEW}@new.example.com.`], to: [["10.0.10.1"], ["10.0.10.2"]] }
);

row(
	"7.23 the zone is added while a call is held and a second client asks: both get the hosted address, one call",
	async () => {
		const api = await env({ answers: chain });
		api.ask(ask(APP));
		api.push(indexOf([zoneNew()]));
		api.ask(ask(APP), lan(51));
		await api.pump();
		const both = api.replies().map(short);
		const calls = api.calls.length;
		return { both, calls, later: await asks(api, ask(APP)) };
	},
	{ both: [HOSTED, HOSTED], calls: 1, later: HOSTED }
);

row(
	"7.24 a cached chain that ends at the hosted name it started from is SERVFAIL each time",
	async () => {
		const api = await env({ zones: [site()], answers: (question, options) => follow(options, question.name, "www.example.com.") });
		const seen = await asks(api, WWW);
		return { seen, calls: api.calls.length };
	},
	{ seen: "2 []", calls: 1 }
);

row(
	"7.25 a body stored for a hosted alias into a zone isn't used once the zone is gone",
	async () => {
		// the alias is in a zone that is no parent of the one that goes: under `example.com.` the target would then be that zone's NXDOMAIN
		const other = () => hosted("example.org.", { "b.example.org.": alias(NEW) });
		const api = await env({ zones: [other(), zoneNew()] });
		const there = await asks(api, ask("b.example.org."));
		// the second and third question took the stored body, so there was one to carry over
		const { hit } = api.counters().bodies;
		api.push(indexOf([other()]));
		const gone = await asks(api, ask("b.example.org."));
		return { there, hit, gone, asked: api.asked() };
	},
	{ there: HOSTED, hit: 2, gone: PUBLIC, asked: [NEW] }
);
