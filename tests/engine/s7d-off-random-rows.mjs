/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7d-off-random-rows.mjs
 *	@Date: 2026-12-25T08:00:00-08:00 (1798214400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T08:00:00-08:00 (1798214400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Row D13 of slice S7d (CLDMV/digby#13): random layouts with switched-off zones at any depth, and a push while questions
 * wait. Outside the LAN a private zone gives the same octets switched off as on; every reply says what it would without the switched-off
 * zones, TTLs aside; and every TTL is that reply's, or 60 where section 6.10 limits it. The table of 6.10 is written out here a second
 * time. No reserved name is in it: rows D7 and D8 have those. The first layout and its first question are fixed, so that no seed is
 * without a private switched-off zone that is asked about and that a public name server is named in.
 */

import { env, follow, hosted, lan, out, soaOf, text, wire } from "../helpers/s7b-env.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { T, alias, cut, glue, host, indexOf, part, recA, routed, rr } from "../helpers/s3-zones.mjs";

export const rows = [];

const APEXES = ["example.com.", "lan.example.com.", "deep.lan.example.com.", "example.org.", "corp.example.org."];
const NAMES = ["com.", "org.", "app.example.net.", ...APEXES.flatMap((apex) => [apex, `www.${apex}`, `cname.${apex}`, `x.sub.${apex}`, `ns.${apex}`, `none.${apex}`])];
const LAYOUTS = 10;
const QUESTIONS = 14;

/** One zone of a layout: absent, or hosted or forwarded, private or not, on or switched off. */
function roll(random) {
	const type = random() < 0.3 ? "absent" : random() < 0.6 ? "hosted" : "forward";
	return { type, hidden: random() < 0.45, off: random() < 0.4, to: Math.floor(random() * APEXES.length) };
}

/** A layout: a zone or nothing for every apex, and now and then a root zone, forwarded or switched off. */
function layout(random) {
	const zones = Object.fromEntries(APEXES.map((apex) => [apex, roll(random)]));
	if (random() < 0.2) zones["."] = { type: "forward", hidden: false, off: random() < 0.5, to: 0 };
	return zones;
}

/** The first layout of every seed: nothing but one private zone that is off. */
const FIRST = Object.freeze({ ...Object.fromEntries(APEXES.map((apex) => [apex, { type: "absent", hidden: false, off: false, to: 0 }])), "lan.example.com.": { type: "hosted", hidden: true, off: true, to: 0 } });
/** Its first question. The server that {@link answers} asks about for this name is `ns.lan.example.com.`, in that zone. */
const FIRST_QUESTION = Object.freeze({ name: "www.lan.example.com.", type: T.A });

function snapshot(name, z) {
	if (z.type === "forward") return routed(name, "forward", { hidden: z.hidden });
	const nodes = {
		[`www.${name}`]: host("10.0.10.1"),
		[`cname.${name}`]: alias(`www.${APEXES[z.to]}`),
		[`sub.${name}`]: cut(`ns.sub.${name}`),
		[`ns.sub.${name}`]: glue(rr(T.A, 3600, { address: "10.0.10.53" })),
		[`ns.${name}`]: host("10.0.10.2")
	};
	return hosted(name, nodes, { hidden: z.hidden });
}

/** The index of a layout. `on`: every private zone that is off is on. `drop`: zones left out altogether. */
function build(zones, { on = false, drop = () => false } = {}) {
	const enabled = [];
	const disabled = [];
	for (const [name, z] of Object.entries(zones)) {
		if (z.type === "absent" || drop(z)) continue;
		if (z.off && !(on && z.hidden)) disabled.push({ zone: name, hidden: z.hidden });
		else enabled.push(snapshot(name, z));
	}
	return indexOf(enabled, { disabled });
}

const hash = (name) => [...name].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7);

/** A public resolver that depends on the question's name and on what `address` says about a server name, and on nothing else. */
function answers(question, options) {
	const h = hash(question.name);
	const said = options.address(`ns.${APEXES[h % APEXES.length]}`, { kind: "stub", zone: "x.example." });
	const code = said === null ? 1 : said.route ? 2 : said.addresses.length === 0 ? 3 : 4;
	const address = `203.0.113.${code}`;
	if (question.type === T.DS) return part({ authorities: [soaOf(".", 3600, 3600)] });
	if (h % 4 === 0 && !question.name.startsWith("t.")) return follow(options, question.name, `t.${APEXES[h % APEXES.length]}`, address, 3600);
	if (h % 4 === 1) return part({ rcode: 3, authorities: [soaOf(".", 3600, 3600)] });
	return part({ answers: [recA(question.name, address, 3600)] });
}

/** Ask every question, push the second index while some of them wait, and let all end. */
async function run(first, second, questions, source) {
	const api = await env({ index: first, answers });
	for (const question of questions) api.ask(question, source);
	const before = api.channel.sent.length;
	api.push(second);
	await api.pump();
	return {
		before,
		octets: api.channel.sent.map((sent) => Buffer.from(sent.bytes).toString("hex")),
		calls: api.calls.map((call) => `${call.question.name} ${call.question.type} ${call.options.route?.id ?? "-"}`),
		replies: api.channel.sent.map((sent) => wire.decode(sent.bytes))
	};
}

/** A reply without its TTLs, and its TTLs. */
function split(reply) {
	const records = [...reply.answers, ...reply.authorities, ...reply.additionals.filter((r) => r.type !== 41)];
	const lines = records.map((r) => text(r).split(" ").toSpliced(1, 1).join(" "));
	return { bare: JSON.stringify([reply.rcode, reply.flags.aa, reply.answers.length, reply.authorities.length, lines]), ttls: records.map((r) => r.ttl) };
}

const parent = (name) => name.slice(name.indexOf(".") + 1) || ".";

/** Whether the closest zone at or above a name, of those the client may see, is switched off. */
function inside(zones, name, isLan) {
	for (let at = name; ; at = parent(at)) {
		const z = zones[at];
		if (z !== undefined && z.type !== "absent" && (isLan || !z.hidden)) return z.off;
		if (at === ".") return false;
	}
}

/** The table of section 6.10 for a reply of this generator, which has no NSEC, NSEC3 or DNAME. */
function limited(zones, isLan, question, reply) {
	const names = [question.name, ...reply.answers.filter((r) => r.type === T.CNAME).map((r) => r.data.target)];
	const last = names[names.length - 1];
	if (names.some((name) => inside(zones, name, isLan))) return true;
	const own = zones[last];
	if (question.type === T.DS && own !== undefined && own.type !== "absent" && !own.off && inside(zones, parent(last), isLan)) return true;
	return reply.rcode === 3 && Object.entries(zones).some(([name, z]) => z.off && z.type !== "absent" && (isLan || !z.hidden) && name !== last && (last === "." || name.endsWith(`.${last}`)));
}

for (const seed of [11, 23, 47, 89]) {
	rows.push({
		title: `D13 seed ${seed}: random layouts with switched-off zones and a push while questions wait`,
		timeout: 60_000,
		run: async () => {
			const random = seeded(seed);
			const pick = (list) => list[Math.floor(random() * list.length)];
			const octets = [];
			const content = [];
			const ttls = [];
			const layouts = new Set();
			const asked = new Set();
			let mattered = 0;
			let replies = 0;
			for (let n = 0; n < LAYOUTS; n++) {
				const one = n === 0 ? FIRST : layout(random);
				const two = n === 0 ? FIRST : { ...one, [pick(APEXES)]: roll(random), [pick(APEXES)]: roll(random) };
				layouts.add(JSON.stringify([one, two]));
				const questions = Array.from({ length: QUESTIONS }, (_, i) => (n === 0 && i === 0 ? FIRST_QUESTION : { name: pick(NAMES), type: random() < 0.25 ? T.DS : T.A }));
				for (const question of questions) asked.add(`${question.name} ${question.type}`);
				for (const [who, isLan, source] of [["lan", true, lan()], ["out", false, out()]]) {
					const at = `layout ${n} ${who}`;
					const got = await run(build(one), build(two), questions, source);
					if (!isLan) {
						const on = await run(build(one, { on: true }), build(two, { on: true }), questions, source);
						if (JSON.stringify([got.octets, got.calls]) !== JSON.stringify([on.octets, on.calls])) octets.push(at);
					}
					const drop = (z) => z.off && (isLan || !z.hidden);
					const without = await run(build(one, { drop }), build(two, { drop }), questions, source);
					const others = new Map(without.replies.map((reply) => [reply.id, reply]));
					if (got.replies.length !== QUESTIONS || without.replies.length !== QUESTIONS) content.push(`${at}: ${got.replies.length} and ${without.replies.length} replies`);
					got.replies.forEach((reply, position) => {
						const question = questions.find((q) => q.name === reply.questions[0].name && q.type === reply.questions[0].type);
						const other = others.get(reply.id);
						if (other === undefined) return;
						const mine = split(reply);
						const theirs = split(other);
						const label = `${at} ${question.name} ${question.type}`;
						replies++;
						if (mine.bare !== theirs.bare) {
							content.push(`${label}: ${mine.bare} / ${theirs.bare}`);
							return;
						}
						const cap = limited(position < got.before ? one : two, isLan, question, reply);
						if (cap && mine.ttls.length > 0) mattered++;
						const wanted = theirs.ttls.map((ttl) => (cap ? Math.min(ttl, 60) : ttl));
						if (JSON.stringify(mine.ttls) !== JSON.stringify(wanted)) ttls.push(`${label}: ${mine.ttls} wanted ${wanted}`);
					});
				}
			}
			console.log(`D13 seed ${seed}: ${layouts.size} different layouts, ${asked.size} different questions, ${replies} replies, ${mattered} with a switched-off zone that mattered`);
			return { octets: octets.slice(0, 5), content: content.slice(0, 5), ttls: ttls.slice(0, 5), enough: layouts.size === LAYOUTS && asked.size >= 25 && mattered >= 25 };
		},
		expect: { octets: [], content: [], ttls: [], enough: true }
	});
}
