/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7b-zone-rows.mjs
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
 * @fileoverview Rows 7.26 to 7.45 of the query engine (CLDMV/digby#13, slice S7b) as data: names that must not be denied, DS, private
 * and held zones, and what a resolver is told about our zones. Each row is `{ title, run, expect, timeout }`. Rows 7.40 and 7.41, and
 * the switched-off cases of 7.35, are in `s7d-off-rows.mjs`.
 */

import { OUT_SAME, asks, down, edns, env, follow, hosted, lan, once, out, reject, settle, short, sides, soaOf, values } from "../helpers/s7b-env.mjs";
import { T, alias, cut, heldIndex, host, indexOf, part, recA, recCname, recNsec, recSig, record, routed } from "../helpers/s3-zones.mjs";

export const rows = [];
const row = (title, run, expect, timeout = 10_000) => rows.push({ title, run, expect, timeout });

const ask = (name, over = {}) => ({ name, ...over });
const ds = (name) => ({ name, type: T.DS, edns: edns({ dnssecOk: true }) });
/** What a row looks at in a reply when the records matter: rcode, answers, authorities. */
const records = (reply) => [reply.rcode, reply.answers, reply.authorities];
const nxdomain = (owner) => () => part({ rcode: 3, authorities: [soaOf(owner)] });

row(
	"7.26 a cached NXDOMAIN above a zone is NODATA while the zone is there and NXDOMAIN when it isn't, from the same entry, for A and DS",
	async () => {
		const run = async (first) => {
			const corp = () => indexOf([hosted("corp.internal.")]);
			const api = await env({ index: first ? corp() : indexOf([]), answers: nxdomain(".") });
			const both = async () => [await asks(api, ask("internal.")), await asks(api, ask("internal.", { type: T.DS }))];
			const seen = [await both()];
			if (!first) {
				api.push(corp());
				seen.push(await both());
			}
			api.push(indexOf([]));
			seen.push(await both());
			return { seen, calls: api.calls.length };
		};
		return [await run(false), await run(true)];
	},
	[
		{ seen: [["3 []", "3 []"], ["0 []", "0 []"], ["3 []", "3 []"]], calls: 2 },
		{ seen: [["0 []", "0 []"], ["3 []", "3 []"]], calls: 2 }
	]
);

row(
	"7.27 a question of type CNAME for an alias into a hosted zone gets the alias alone, from one call",
	async () => {
		const api = await env({ zones: [hosted("lan.example.com.")], answers: (question) => part({ answers: [recCname(question.name, "host.lan.example.com.")] }) });
		const seen = await asks(api, ask("app.example.net.", { type: T.CNAME }), lan(), undefined, 2);
		return { seen, calls: api.calls.length };
	},
	{ seen: "0 [] host.lan.example.com.", calls: 1 }
);

const PROOF = () => part({ authorities: [soaOf("arpa."), recNsec("home.arpa.", "in-addr.arpa.", [2, 46, 47])], authenticated: true });
const PROOF_LINES = ["arpa. 300 SOA", "home.arpa. 300 NSEC in-addr.arpa."];
const homeArpa = () => hosted("home.arpa.", { "host.home.arpa.": host("10.0.10.20") });

row(
	"7.28 a reserved hosted zone's DS with DO is the parent's proof, kept; 100 queries after it expired make one call; names in the zone come from the zone",
	async () => {
		const api = await env({ zones: [homeArpa()], answers: PROOF });
		const first = records(await api.answer(ds("home.arpa.")));
		const second = records(await api.answer(ds("home.arpa.")));
		const kept = api.calls.length;
		api.clock.advance(301_000);
		const before = api.channel.sent.length;
		for (let i = 0; i < 100; i++) api.ask(ds("home.arpa."));
		await api.pump();
		const many = api.replies().slice(before);
		const calls = api.calls.length;
		const inside = await once(api, ask("host.home.arpa."));
		return { first, second, kept, many: [many.length, new Set(many.map((reply) => JSON.stringify(reply))).size], calls: [calls, api.calls.length], inside };
	},
	{ first: [0, [], PROOF_LINES], second: [0, [], PROOF_LINES], kept: 1, many: [100, 1], calls: [2, 2], inside: "0 [] 10.0.10.20" }
);

row(
	"7.29 public DNS down: the zone's NODATA at 4 s with a SOA TTL of 5, again at once with no call, and the proof after 5 s when DNS is back",
	async () => {
		const api = await env({ zones: [homeArpa()], answers: PROOF });
		api.ask(ds("home.arpa."));
		api.clock.advance(3999);
		await settle();
		const early = api.channel.sent.length;
		api.clock.advance(1);
		await settle();
		const late = records(api.last());
		api.ask(ds("home.arpa."));
		await settle();
		const again = [records(api.last()), api.calls.length];
		api.clock.advance(5001);
		const back = records(await api.answer(ds("home.arpa.")));
		return { early, late, again, back, calls: api.calls.length };
	},
	{ early: 0, late: [0, [], ["home.arpa. 5 SOA"]], again: [[0, [], ["home.arpa. 5 SOA"]], 1], back: [0, [], PROOF_LINES], calls: 2 }
);

row(
	"7.30 public DNS down with an expired proof in the cache: the stale proof at 1.8 s with extended error 3",
	async () => {
		const api = await env({ zones: [homeArpa()], answers: PROOF });
		await api.answer(ds("home.arpa."));
		api.clock.advance(301_000);
		api.ask(ds("home.arpa."));
		api.clock.advance(1799);
		await settle();
		const early = api.channel.sent.length;
		api.clock.advance(1);
		await settle();
		const reply = api.last();
		return { early, reply: [reply.rcode, reply.ad, reply.error, reply.authorities] };
	},
	{ early: 1, reply: [0, false, [3], ["arpa. 30 SOA", "home.arpa. 30 NSEC in-addr.arpa."]] }
);

row(
	"7.31 a reserved hosted zone whose parent says NXDOMAIN answers NODATA, from one call",
	async () => {
		const api = await env({ zones: [hosted("127.in-addr.arpa.")], answers: nxdomain("in-addr.arpa.") });
		const seen = await asks(api, ds("127.in-addr.arpa."), lan(), undefined, 2);
		return { seen, calls: api.calls.length };
	},
	{ seen: "0 []", calls: 1 }
);

row(
	"7.32 a hosted zone that isn't reserved answers its DS and its names itself: the resolver is never called",
	async () => {
		const api = await env({ zones: [hosted("lan.example.com.", { "host.lan.example.com.": host("10.0.10.20") })], answers: down });
		return { ds: await once(api, ds("lan.example.com.")), there: await once(api, ask("host.lan.example.com.")), not: await once(api, ask("no.lan.example.com.")), calls: api.calls.length };
	},
	{ ds: "0 []", there: "0 [] 10.0.10.20", not: "3 []", calls: 0 }
);

const Z = "lan.home.example.com.";
const BELOW = `x.${Z}`;
const ABOVE = "home.example.com.";

row(
	"7.33 a forward or stub zone under a forwarded or cut parent: NODATA at it, NXDOMAIN below, NODATA between, cached and stale; the entries stay NXDOMAIN",
	async () => {
		const out = [];
		for (const kind of ["forward", "stub"]) {
			for (const parent of [routed("example.com.", "forward"), hosted("example.com.", { [ABOVE]: cut("ns.example.net.") })]) {
				const api = await env({ zones: [routed(Z, kind, { fingerprint: "b".repeat(64) }), parent], answers: nxdomain("example.com.") });
				const three = async (give) => [await once(api, ask(Z), lan(), give), await once(api, ask(BELOW), lan(), give), await once(api, ask(ABOVE), lan(), give)];
				const fresh = await three();
				const cached = await three();
				const entries = api.engine.cache.dump().entries.map((entry) => entry.rcode);
				const calls = api.calls.length;
				api.clock.advance(301_000);
				out.push({ fresh, cached, entries, calls, stale: await three(down) });
			}
		}
		return out;
	},
	Array.from({ length: 4 }, () => ({ fresh: ["0 []", "3 []", "0 []"], cached: ["0 []", "3 []", "0 []"], entries: [3, 3, 3], calls: 3, stale: ["0 [3]", "3 [19]", "0 [3]"] }))
);

row(
	"7.34 a stale NXDOMAIN above a zone is NODATA with TTL 30 and error 3, and NXDOMAIN with error 19 once the zone is gone",
	async () => {
		const api = await env({ answers: nxdomain(".") });
		await once(api, ask("internal."));
		api.clock.advance(301_000);
		api.push(indexOf([hosted("corp.internal.")]));
		await once(api, ask("internal."), lan(), down);
		const there = [short(api.last()), api.last().authorities];
		api.push(indexOf([]));
		await once(api, ask("internal."), lan(), down);
		return { there, gone: [short(api.last()), api.last().authorities] };
	},
	{ there: ["0 [3]", [". 30 SOA"]], gone: ["3 [19]", [". 30 SOA"]] }
);

/** What the three names around `Z` get from one side, each asked three times. */
const around = async (api, source, give) => [await asks(api, ask(Z), source, give), await asks(api, ask(BELOW), source, give), await asks(api, ask(ABOVE), source, give)];
const STATES = {
	hidden: () => indexOf([hosted(Z, {}, { hidden: true })]),
	failed: () => indexOf([], { failed: [{ zone: Z, hidden: false }] }),
	failedHidden: () => indexOf([], { failed: [{ zone: Z, hidden: true }] })
};
const shut = { fresh: ["2 [14]", "2 [14]", "0 []"], stale: ["2 [14]", "2 [14]", "0 [3]"] };
const absent = { fresh: ["3 []", "3 []", "3 []"], stale: ["3 [19]", "3 [19]", "3 [19]"] };
const own = { fresh: ["0 []", "3 []", "0 []"], stale: ["0 []", "3 []", "0 [3]"] };
const phases = (lanSide, outSide) => ({ public: [lanSide.fresh, outSide.fresh], cached: [lanSide.fresh, outSide.fresh], stale: [lanSide.stale, outSide.stale] });

row(
	"7.35 a private, failed or failed and private zone without a parent: public, cached and stale answers at, below and above it, inside and outside",
	async () => {
		const answers = nxdomain("example.com.");
		const result = {};
		for (const [state, index] of Object.entries(STATES)) {
			const sides = async (api, give) => [await around(api, lan(), give), await around(api, out(), give)];
			const open = await env({ index: index(), answers });
			const seen = { public: await sides(open) };
			const asked = [...new Set(open.asked())].sort();
			for (const phase of ["cached", "stale"]) {
				const api = await env({ answers });
				await sides(api);
				if (phase === "stale") api.clock.advance(301_000);
				api.push(index());
				seen[phase] = await sides(api, phase === "stale" ? down : undefined);
			}
			result[state] = { ...seen, asked };
		}
		return result;
	},
	{
		hidden: { ...phases(own, absent), asked: [ABOVE, Z, BELOW].sort() },
		failed: { ...phases(shut, shut), asked: [ABOVE] },
		failedHidden: { ...phases(shut, absent), asked: [ABOVE, Z, BELOW].sort() }
	},
	30_000
);

row(
	"7.36 a reserved forward zone's DS with DO goes to the public side: the proof, NODATA for an NXDOMAIN, SERVFAIL for no answer; the zone's server is never asked",
	async () => {
		const result = [];
		for (const answers of [PROOF, nxdomain("arpa."), down]) {
			const api = await env({ zones: [routed("home.arpa.")], answers });
			const reply = await api.answer(ds("home.arpa."));
			result.push({ reply: [reply.rcode, reply.error, reply.authorities], routes: api.calls.map((call) => call.options.route) });
		}
		return result;
	},
	[
		{ reply: [0, [], PROOF_LINES], routes: [null] },
		{ reply: [0, [], ["arpa. 300 SOA"]], routes: [null] },
		{ reply: [2, [23], []], routes: [null] }
	]
);

row(
	"7.37 a signed stub zone's DS comes from above: the DS, the servers' NODATA when above denies it, the same with TTL 5 when nothing answers; an unsigned private one asks nothing outside",
	async () => {
		const signed = part({ authorities: [soaOf("example.com."), recSig("example.com.", T.SOA, "example.com.")] });
		const above = {
			ds: () => part({ answers: [record("example.com.", T.DS, { keyTag: 1, algorithm: 13, digestType: 2, digest: new Uint8Array([1, 2]) })] }),
			denied: nxdomain("com."),
			silent: down
		};
		const result = {};
		for (const [name, give] of Object.entries(above)) {
			const api = await env({ zones: [routed("example.com.", "stub")], answers: (question, options) => (options.route === null ? give() : signed) });
			const first = records(await api.answer(ds("example.com.")));
			const second = records(await api.answer(ds("example.com.")));
			result[name] = { first, second, calls: api.calls.length };
		}
		const api = await env({ zones: [routed("lan.example.com.", "stub", { hidden: true })], answers: () => part({ authorities: [soaOf("lan.example.com.")] }) });
		const first = records(await api.answer(ds("lan.example.com.")));
		const second = records(await api.answer(ds("lan.example.com.")));
		return { ...result, unsigned: { first, second, asked: api.asked() } };
	},
	(() => {
		const twice = (reply, calls = 2) => ({ first: reply, second: reply, calls });
		const nodata = (ttl) => [0, [], [`example.com. ${ttl} SOA`, `example.com. ${ttl} RRSIG SOA`]];
		const unsigned = [0, [], ["lan.example.com. 300 SOA"]];
		return { ds: twice([0, ["example.com. 300 DS 1"], []]), denied: twice(nodata(300)), silent: twice(nodata(5)), unsigned: { first: unsigned, second: unsigned, asked: ["lan.example.com.@lan.example.com."] } };
	})()
);

row(
	"7.38 DS through an alias, for a cut in a hosted zone and for a stub zone, fresh, cached and stale: the alias and then what the direct question gets",
	async () => {
		const cases = {
			cut: { zones: [hosted("example.com.", { "sub.example.com.": cut("ns.example.net.") })], alias: "alias.sub.example.com.", target: "sub.example.com." },
			stub: { zones: [routed("sub.example.org.", "stub")], alias: "alias.sub.example.org.", target: "sub.example.org." }
		};
		const view = (reply) => [reply.rcode, values(reply), reply.authorities.map((line) => line.split(" ")[0])];
		const result = {};
		for (const [name, one] of Object.entries(cases)) {
			const answers = (question, options) => (question.name === one.alias ? follow(options, question.name, one.target) : part({ authorities: [soaOf(one.target)] }));
			const api = await env({ zones: one.zones, answers });
			const both = async (give) => {
				const seen = [];
				for (const asked of [one.alias, one.target]) {
					await once(api, { name: asked, type: T.DS }, lan(), give);
					seen.push(view(api.last()));
				}
				return seen;
			};
			const fresh = await both();
			const cached = await both();
			api.clock.advance(301_000);
			result[name] = { fresh, cached, stale: await both(down) };
		}
		return result;
	},
	(() => {
		const all = (target, owner) => {
			const seen = [
				[0, [target], [owner]],
				[0, [], [owner]]
			];
			return { fresh: seen, cached: seen, stale: seen };
		};
		return { cut: all("sub.example.com.", "example.com."), stub: all("sub.example.org.", "sub.example.org.") };
	})()
);

/**
 * A resolver that looks for name servers as a resolver does: `address` first, and public DNS only for a name it says nothing about.
 * `outside` collects the names that went to public DNS. It answers 10.0.10.60 when it reached the server at `at`, and fails else.
 */
function servers(walk, at = "10.0.10.53") {
	const outside = [];
	const reach = (options, host, from) => {
		const said = options.address(host, from);
		if (said === null) {
			outside.push(host);
			return [];
		}
		return said.addresses ?? [said.route];
	};
	return {
		outside,
		begin: (question, options) => walk(question, options, reach),
		answers: (question, options, call, reached) => {
			if (!reached.includes(at)) throw reject();
			return part({ answers: [recA(question.name, "10.0.10.60")] });
		}
	};
}
/** The route's own servers: their addresses, and for one without any, what `address` says for its name. */
const ofRoute = (options, reach) => options.route.servers.flatMap((server) => (server.addresses.length > 0 ? server.addresses : reach(options, server.name, options.route)));

row(
	"7.39 a cut served from a private hosted zone: the LAN client's server is asked; a client outside in the same view never gets the address or what that server said, and the server's name is sent out only when public DNS gave it",
	async () => {
		const ns = "ns1.lan.example.org.";
		const model = servers((question, options, reach) => (options.route === null ? reach(options, ns, null) : ofRoute(options, reach)));
		// no zone of ours is above the private one: under a visible parent a client outside is told "no address", and nothing goes out
		const zones = [hosted("example.com.", { "k8s.example.com.": cut(ns) }), hosted("lan.example.org.", { [ns]: host("10.0.10.53") }, { hidden: true })];
		const api = await env({ zones, views: sides(OUT_SAME), begin: model.begin, answers: model.answers });
		const inside = [await once(api, ask("app.k8s.example.com.")), await once(api, ask("www.example.net."))];
		const delegated = await once(api, ask("app.k8s.example.com."), out());
		const sentOut = [...model.outside];
		const publicName = await once(api, ask("www.example.net."), out());
		return { inside, delegated, sentOut, publicName, sentAfter: model.outside };
	},
	{ inside: ["0 [] 10.0.10.60", "0 [] 10.0.10.60"], delegated: "2 [23]", sentOut: [], publicName: "2 [23]", sentAfter: ["ns1.lan.example.org."] }
);

/** The private zone has no zone of ours above it: a client outside is told "no address" only because of who gave the name. */
const cutAt53 = () => [hosted("example.com.", { "k8s.example.com.": cut("ns1.example.com."), "ns1.example.com.": host("10.0.10.53") }), hosted("lan.example.org.", { "ns2.lan.example.org.": host("10.0.10.54") }, { hidden: true })];
const APP_DEV = "app.dev.k8s.example.com.";
/** What the server at 10.0.10.53 refers to, and what follows: each step names the server that gave the next name. */
const referred = (options, reach, ...hosts) => {
	let from = "ns1.example.com.";
	let found = [];
	for (const next of hosts) {
		found = reach(options, next, { kind: "server", name: from });
		from = next;
	}
	return found;
};

row(
	"7.44 a private server that names a private host, directly and through a stub zone: SERVFAIL, and the name is never sent out",
	async () => {
		const model = servers((question, options, reach) => {
			if (options.route !== null) return referred(options, reach, "ns2.lan.example.org.");
			const [stub] = reach(options, "ns.corp.example.net.", null);
			return reach(options, "ns2.lan.example.org.", { kind: stub.kind, zone: stub.zone });
		}, "10.0.10.54");
		const api = await env({ zones: [...cutAt53(), routed("corp.example.net.", "stub")], begin: model.begin, answers: model.answers });
		const seen = [await once(api, ask(APP_DEV), out()), await once(api, ask("www.example.net."), out())];
		// the control: a LAN client is given the address, so a SERVFAIL above means that it was held back
		const inside = [await once(api, ask(APP_DEV)), await once(api, ask("www.example.net."))];
		return { seen, inside, outside: model.outside };
	},
	{ seen: ["2 [23]", "2 [23]"], inside: ["0 [] 10.0.10.60", "0 [] 10.0.10.60"], outside: [] }
);

row(
	"7.45 the same one step further, through a public server name: that name is looked up outside, the private one never",
	async () => {
		const model = servers((question, options, reach) => referred(options, reach, "ns.example.net.", "ns2.lan.example.org."), "10.0.10.54");
		const api = await env({ zones: cutAt53(), begin: model.begin, answers: model.answers });
		const seen = await once(api, ask(APP_DEV), out());
		const sent = [...model.outside];
		return { seen, outside: sent, inside: await once(api, ask(APP_DEV)) };
	},
	{ seen: "2 [23]", outside: ["ns.example.net."], inside: "0 [] 10.0.10.60" }
);

const APP = "app.example.net.";
const site = (ttl = 3600) => hosted("example.com.", { "www.example.com.": alias(APP, ttl) });
const held = (index) => heldIndex(index, [{ zone: "example.com.", everyone: false }]);

row(
	"7.42 a privacy change while a query waits: held is SERVFAIL 14, a swap without a hold is the new version; one call each",
	async () => {
		const result = [];
		for (const next of [held(indexOf([site()])), indexOf([site(60)])]) {
			const api = await env({ zones: [site()] });
			api.ask(ask("www.example.com."), out());
			api.push(next);
			await api.pump();
			result.push({ reply: [short(api.last()), api.last().answers], calls: api.calls.length });
		}
		return result;
	},
	[
		{ reply: ["2 [14]", []], calls: 1 },
		{ reply: [`0 [] ${APP} 203.0.113.7`, [`www.example.com. 60 CNAME ${APP}`, `${APP} 300 A 203.0.113.7`]], calls: 1 }
	]
);

row(
	"7.43 held, then private: a client outside gets the old address, SERVFAIL, then what a name in no zone gets; the old address in no reply after the hold",
	async () => {
		const zone = (hidden) => hosted("example.com.", { "www.example.com.": host("10.0.10.20") }, { hidden });
		const api = await env({ zones: [zone(false)] });
		const step = () => asks(api, ask("www.example.com."), out(), undefined, 20);
		const seen = [await step()];
		api.push(held(indexOf([zone(false)])));
		seen.push(await step());
		api.push(indexOf([zone(true)]));
		seen.push(await step());
		return { seen, calls: api.calls.length };
	},
	{ seen: ["0 [] 10.0.10.20", "2 [14]", "0 [] 203.0.113.7"], calls: 1 }
);
